import { runWritingCoach, writingModelAvailable } from './writing-coach.mjs';

const app = {
  id: 'writers-block',
  name: 'Writers Block',
  description: 'Develop an idea, notes, or a draft into a piece you’re ready to share.',
  path: '/apps/writers-block',
};
const base = '/apps/writers-block';
const fields = 'id,title,content,revision,created_at,updated_at';
const projectPath = /^\/apps\/writers-block\/projects\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:\/(coach|export))?$/i;
const maxBodyBytes = 1_000_000;
const modelRequests = new Map();
let modelWindow = -1;
let totalModelRequests = 0;
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const string = (value, max) => typeof value === 'string' && value.length <= max;
const revision = (value) => Number.isInteger(value) && value > 0 && value <= 2147483647;
const queryRevision = (value) => /^[1-9][0-9]{0,9}$/.test(value ?? '') ? Number(value) : NaN;

// Best-effort burst protection on each warm function instance. The provider adapter caps each call.
function takeModelSlot(accountId) {
  const window = Math.floor(Date.now() / 60_000);
  if (window !== modelWindow) {
    modelWindow = window;
    totalModelRequests = 0;
    modelRequests.clear();
  }
  const accountRequests = modelRequests.get(accountId) ?? 0;
  if (accountRequests >= 6 || totalModelRequests >= 60) return false;
  modelRequests.set(accountId, accountRequests + 1);
  totalModelRequests += 1;
  return true;
}

async function readBody(request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let raw = '';
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBodyBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      raw += decoder.decode(value, { stream: true });
    }
    const body = JSON.parse(raw + decoder.decode());
    return object(body) ? body : null;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

function validProject(body) {
  if (!body || !string(body.title, 200)) return false;
  const { content } = body;
  if (!object(content) || content.type !== app.id ||
      !['essay', 'explainer'].includes(content.format) ||
      !['idea', 'notes', 'draft'].includes(content.source) ||
      !['draft', 'finished'].includes(content.status) ||
      !string(content.original, 500_000)) return false;

  const { brief, sections } = content;
  if (!object(brief) || typeof brief.confirmed !== 'boolean' ||
      !['reader', 'idea', 'outcome', 'channel'].every((key) => string(brief[key], 8_000)) ||
      !Array.isArray(sections) || sections.length > 100) return false;

  const ids = new Set();
  for (const section of sections) {
    if (!object(section) || !string(section.id, 128) || !section.id || ids.has(section.id) ||
        !string(section.title, 500) || !string(section.purpose, 8_000) ||
        !string(section.text, 500_000) || typeof section.skipped !== 'boolean') return false;
    ids.add(section.id);
  }
  return true;
}

function exportText(project, format) {
  const markdown = format === 'markdown';
  const content = [];
  if (project.title.trim()) content.push(markdown ? `# ${project.title}` : project.title);
  for (const section of project.content.sections) {
    if (section.skipped) continue;
    if (section.title.trim()) content.push(markdown ? `## ${section.title}` : section.title);
    if (section.text) content.push(section.text);
  }
  return content.join('\n\n');
}

function projectData(row) {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    revision: row.revision,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function hostedAppRoutes({ request, method, path, params, token, account, supa, ok, err }) {
  if (path !== '/apps' && path !== base && !path.startsWith(`${base}/`)) return null;
  if (!account) return err(404, 'no_account', 'Make a business first, or open an invite link.');

  const canManage = ['owner', 'admin'].includes(account.role) && account.flows == null;
  const canRequestModel = ['owner', 'admin', 'helper'].includes(account.role) && account.flows == null;
  const rpc = (name, body = {}) => supa(`/rest/v1/rpc/${name}`, {
    token,
    method: 'POST',
    body: { p_account_id: account.id, ...body },
  });
  const appStatus = () => supa(
    `/rest/v1/fw_account_apps?select=enabled&account_id=eq.${encodeURIComponent(account.id)}&app_key=eq.${app.id}`,
    { token },
  );
  const serverError = (message) => err(500, 'internal', message);
  const invalid = (message) => err(400, 'validation_failed', message);
  const missing = () => err(404, 'not_found', 'That project is unavailable.');
  const inactive = () => err(403, 'app_inactive', 'Writers Block is disabled for this business.');
  const conflict = (current) => err(409, 'conflict', 'This project has changed. Reload the saved revision before applying edits.', {
    current_revision: current,
  });
  const failed = (result, message) => {
    if (result.data?.code === 'PT404') return missing();
    if (result.data?.code === 'PT403') return inactive();
    if (result.status === 401 || result.status === 403 || result.data?.code === '42501') {
      return err(403, 'forbidden', 'You do not have permission to do that.');
    }
    return serverError(message);
  };

  if (path === `${base}/activate` && (method === 'POST' || method === 'DELETE')) {
    if (!canManage) return err(403, 'forbidden', 'Only owners and admins can manage apps.');
    const active = method === 'POST';
    const result = await rpc('fw_set_account_app', { p_app_key: app.id, p_enabled: active });
    if (!result.ok) return failed(result, 'Could not change the app setting.');
    return ok(200, { app: { ...app, active } });
  }

  const status = await appStatus();
  if (!status.ok || !Array.isArray(status.data)) return serverError('Could not read the app setting.');
  const active = status.data[0]?.enabled === true;
  if (path === '/apps' && method === 'GET') return ok(200, { apps: [{ ...app, active }], can_manage: canManage });

  const item = path.match(projectPath);
  const projectId = item?.[1];
  const action = item?.[2];
  const collection = path === `${base}/projects`;
  if (!collection && !item) return err(404, 'not_found', 'This app route is unavailable.');

  const projectQuery = `/rest/v1/writers_block_projects?account_id=eq.${encodeURIComponent(account.id)}`;
  const current = () => supa(`${projectQuery}&id=eq.${projectId}&select=${fields}`, { token });
  const stale = async () => {
    const saved = await current();
    if (!saved.ok) return failed(saved, 'Could not check the saved revision.');
    return saved.data?.[0] ? conflict(saved.data[0].revision) : missing();
  };
  const mutation = async (name, body, message) => {
    const result = await rpc(name, body);
    if (result.data?.code === 'PT409') return stale();
    if (!result.ok) return failed(result, message);
    if (!result.data?.[0]) return stale();
    return method === 'DELETE'
      ? new Response(null, { status: 204 })
      : ok(method === 'POST' ? 201 : 200, { project: projectData(result.data[0]) });
  };

  if (collection && method === 'GET') {
    const select = 'id,title,status:content->>status,revision,created_at,updated_at';
    const result = await supa(`${projectQuery}&select=${encodeURIComponent(select)}&order=updated_at.desc,id`, { token });
    if (!result.ok) return failed(result, 'Could not read your projects.');
    const modelAvailable = active && canRequestModel && process.env.WRITERS_BLOCK_COACH_ENABLED !== 'false' && writingModelAvailable();
    return ok(200, { projects: result.data, modelAvailable });
  }
  if (action === 'export' && method === 'GET') {
    const expected = queryRevision(params.get('revision'));
    const format = params.get('format');
    if (!revision(expected) || !['text', 'markdown'].includes(format)) return invalid('Choose an export format and saved revision.');
    const result = await rpc('writers_block_export_project', { p_project_id: projectId, p_expected_revision: expected });
    if (result.data?.code === 'PT409') return stale();
    if (!result.ok) return failed(result, 'Could not read that export.');
    if (!result.data?.[0]) return stale();
    if (!validProject(result.data[0])) return serverError('Could not read the saved document.');
    return ok(200, { text: exportText(result.data[0], format) });
  }

  const readingProject = item && !action && method === 'GET';
  if (!active && !readingProject) return inactive();
  if (collection && method === 'POST') {
    const body = await readBody(request);
    if (!validProject(body)) return invalid('Enter a valid title and project document.');
    return mutation('writers_block_create_project', { p_title: body.title, p_content: body.content }, 'Could not create the project.');
  }
  if (item && !action && method === 'PATCH') {
    const body = await readBody(request);
    if (!validProject(body) || !revision(body.revision)) return invalid('Enter a valid project document and revision.');
    return mutation('writers_block_update_project', {
      p_project_id: projectId, p_expected_revision: body.revision, p_title: body.title, p_content: body.content,
    }, 'Could not save the project.');
  }
  if (item && !action && method === 'DELETE') {
    const expected = request.body ? (await readBody(request))?.revision : queryRevision(params.get('revision'));
    if (!revision(expected)) return invalid('Enter the current revision.');
    return mutation('writers_block_delete_project', {
      p_project_id: projectId, p_expected_revision: expected,
    }, 'Could not delete the project.');
  }
  if (readingProject || (action === 'coach' && method === 'POST')) {
    const result = await current();
    if (!result.ok) return failed(result, 'Could not read the project.');
    if (!result.data?.[0]) return missing();
    const project = projectData(result.data[0]);
    if (!validProject(project)) return serverError('Could not read the saved document.');
    if (!action) return ok(200, { project });

    const body = await readBody(request);
    if (!revision(body?.revision)) return invalid('Choose a saved revision before asking for coaching.');
    if (body.revision !== project.revision) return conflict(project.revision);
    if (process.env.WRITERS_BLOCK_COACH_ENABLED === 'false') {
      return err(503, 'coaching_disabled', 'Coaching is temporarily unavailable. You can still edit and export.');
    }
    const { operation, sectionId, mode, request: instruction, selection, skipped, reply, useModel } = body;
    if ((sectionId !== undefined && sectionId !== null && !string(sectionId, 128)) ||
        (instruction !== undefined && !string(instruction, 8_000)) ||
        (reply !== undefined && !string(reply, 8_000)) ||
        (useModel !== undefined && typeof useModel !== 'boolean') ||
        (skipped !== undefined && (!Array.isArray(skipped) || skipped.length > 100 || !skipped.every((key) => string(key, 128))))) {
      return invalid('Enter a valid coaching request.');
    }
    if (useModel) {
      if (!canRequestModel) return err(403, 'forbidden', 'Your role cannot request model-assisted coaching.');
      if (!['coach', 'review'].includes(operation ?? 'coach')) return invalid('Model-assisted coaching is available for coaching and review.');
      if (!writingModelAvailable()) return err(503, 'model_unavailable', 'Model-assisted coaching is unavailable. You can still use local coaching.');
      if (!takeModelSlot(account.id)) return err(429, 'rate_limited', 'Model-assisted coaching reached its request limit. Try again in a minute.');
    }
    try {
      const coaching = await runWritingCoach(project, { operation, sectionId, mode, request: instruction, selection, skipped, reply, useModel });
      return ok(200, { coaching });
    } catch (error) {
      if (error instanceof TypeError || error instanceof RangeError) return invalid('Enter a valid coaching request.');
      return serverError('Could not run the writing coach.');
    }
  }
  return err(405, 'method_not_allowed', 'This method is unavailable on the app route.');
}
