import { accessToken, chosenAccount, signedInUserId } from '../hosted/auth';

export type Format = 'essay' | 'explainer';
export type Source = 'idea' | 'notes' | 'draft';
export type Mode = 'coach' | 'prompts';
export type Operation = 'coach' | 'review' | 'edit' | 'brief' | 'outline';
export type Pane = 'outline' | 'draft' | 'coach';
export type Brief = { reader: string; idea: string; outcome: string; channel: string; confirmed: boolean };
export type Section = { id: string; title: string; purpose: string; text: string; skipped: boolean };
export type Content = {
  type: 'writers-block';
  format: Format;
  frameworkVersion: 1;
  source: Source;
  status: 'draft' | 'finished';
  brief: Brief;
  sections: Section[];
  original: string;
};
export type ProjectSummary = {
  id: string;
  title: string;
  revision: number;
  updated_at: string;
  status?: Content['status'];
};
export type Project = ProjectSummary & { content: Content };
export type Draft = Pick<Project, 'title' | 'content'>;
export type Feedback = {
  kind: string;
  title: string;
  action: string;
  reason?: string;
  anchor?: { sectionId?: string; quote?: string };
};
export type Proposal =
  | {
      kind: 'replace_text';
      sectionId: string;
      start: number;
      end: number;
      quote: string;
      replacement: string;
      inputRevision: number;
    }
  | { kind: 'update_brief'; brief: Partial<Brief>; inputRevision: number }
  | { kind: 'suggest_outline'; sections: Pick<Section, 'title' | 'purpose'>[]; inputRevision: number };
export type Coaching = {
  inputRevision: number;
  primary: Feedback;
  prompts: string[];
  additional: Feedback[];
  takeaway?: string;
  proposal?: Proposal;
  modelStatus?: 'used' | 'disabled' | 'fallback';
};

export const unsaved = new Map<string, { draft: Draft; revision: number }>();
export const recoveryKey = (id: string) => JSON.stringify([signedInUserId(), chosenAccount(), id]);

export const projectsPath = '/v1/apps/writers-block/projects';
export const projectPath = (id: string) => `${projectsPath}/${encodeURIComponent(id)}`;
export const emptyBrief: Brief = { reader: '', idea: '', outcome: '', channel: '', confirmed: false };
export const briefFields = [
  ['reader', 'Reader'],
  ['idea', 'Central idea'],
  ['outcome', 'Intended takeaway or action'],
  ['channel', 'Channel (optional)'],
] as const;
export const frameworks = {
  essay: [
    ['Opening scene', 'Ground the reader in a specific moment.'],
    ['Tension', 'Show what feels unresolved and why it matters.'],
    ['The turn', 'Show what changes or becomes clear.'],
    ['Meaning', 'Make a reflection the story has earned.'],
  ],
  explainer: [
    ['Question or answer', 'Establish the problem and what the reader will learn.'],
    ['How it works', 'Walk through the mechanism or steps.'],
    ['Example', 'Demonstrate the idea in a concrete situation.'],
    ['Application', 'Show where the advice helps and where it stops.'],
  ],
} satisfies Record<Format, [string, string][]>;

export class RequestFailure extends Error {
  constructor(readonly status: number) {
    super(`Request failed (${status})`);
  }
}

export async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const account = chosenAccount();
  const token = await accessToken();
  if (!token) throw new RequestFailure(401);
  const response = await fetch(path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(account ? { 'x-fw-account': account } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new RequestFailure(response.status);
  const payload = (await response.json()) as { data: T };
  return payload.data;
}

export function errorMessage(error: unknown, fallback: string) {
  if (!(error instanceof RequestFailure)) return fallback;
  if (error.status === 401) return 'Sign in again to continue.';
  if (error.status === 403) return 'Your access to this action changed. Reopen Writers Block to refresh it.';
  if (error.status === 409) return 'A newer saved version exists. Your changes are still in this editor.';
  if (error.status === 413) return 'This piece exceeds the current size limit.';
  if (error.status === 429) return 'Too many requests. Try again in a moment.';
  if (error.status === 503) return 'This service is temporarily unavailable.';
  return fallback;
}

export function section(title = '', purpose = '', text = ''): Section {
  return { id: crypto.randomUUID(), title, purpose, text, skipped: false };
}
