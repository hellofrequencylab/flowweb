// FW-C-286: the Owner points FlowWeb at a model on his own machine and picks which small jobs it does.
//
// fwd keeps the choice (GET and POST /v1/local-ai). On the live site the save is queued and the relay
// applies it on the machine, the way a site settings save travels. An older fwd has no such route, and
// then this says so and shows no form.
import { useEffect, useState } from 'react';
import { type LocalAi, localAi } from '../api/client';

const URL_EXAMPLE = 'http://127.0.0.1:11434/v1';
const MODEL_EXAMPLE = 'qwen3.5:4b';

export function LocalAiSettings({ canChange = true }: { canChange?: boolean }) {
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [data, setData] = useState<LocalAi | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [model, setModel] = useState<string | null>(null);
  const [steps, setSteps] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let live = true;
    localAi.get().then(
      (d) => {
        if (!live) return;
        const ok = Boolean(d) && Array.isArray(d.steps);
        setData(ok ? d : null);
        setState(ok ? 'ready' : 'unavailable');
      },
      () => live && setState('unavailable'),
    );
    return () => {
      live = false;
    };
  }, []);

  const saved = data?.local_ai ?? null;
  const address = url ?? saved?.url ?? '';
  const name = model ?? saved?.model ?? '';
  const picked = steps ?? saved?.steps ?? [];
  const off = !canChange || Boolean(busy);

  const save = async () => {
    setBusy('Saving.');
    setNote(null);
    try {
      const answer = await localAi.save(
        {
          url: address.trim(),
          model: name.trim(),
          steps: (data?.steps ?? []).map((s) => s.id).filter((id) => picked.includes(id)),
          extra: saved?.extra ?? { reasoning_effort: 'none' },
        },
        () => setBusy('Saving. Waiting for your machine to apply it.'),
      );
      if (answer && Array.isArray(answer.steps)) {
        setData(answer);
        setUrl(null);
        setModel(null);
        setSteps(null);
      }
      setNote({ ok: true, text: 'Saved. The flows use it from their next run.' });
    } catch (e) {
      setNote({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="settings-group" aria-labelledby="local-ai-h">
      <h2 id="local-ai-h">
        Local AI
        <span className="setting-desc">
          A model that runs on your own machine. It is free and private, and much weaker than Claude or
          ChatGPT, so it only does the small jobs you pick. When its answer does not pass FlowWeb's check, the
          flow's own AI does the job instead.
        </span>
      </h2>
      <div className="settings-body">
        <div className="panel settings-panel stack">
          {state === 'loading' ? (
            <p>Loading.</p>
          ) : !data ? (
            <p>This FlowWeb version on your machine does not have local AI yet.</p>
          ) : (
            <>
              <label className="stack">
                <span className="field-label">Server address</span>
                <input
                  type="text"
                  value={address}
                  placeholder={URL_EXAMPLE}
                  maxLength={200}
                  readOnly={off}
                  onChange={(e) => setUrl(e.target.value)}
                />
              </label>
              <label className="stack">
                <span className="field-label">Model</span>
                <input
                  type="text"
                  value={name}
                  placeholder={MODEL_EXAMPLE}
                  maxLength={120}
                  readOnly={off}
                  onChange={(e) => setModel(e.target.value)}
                />
              </label>
              <fieldset className="stack">
                <legend className="field-label">Jobs it does</legend>
                {data.steps.map((s) => (
                  <label key={s.id} className="row">
                    <input
                      type="checkbox"
                      checked={picked.includes(s.id)}
                      disabled={off}
                      onChange={(e) =>
                        setSteps(e.target.checked ? [...picked, s.id] : picked.filter((id) => id !== s.id))
                      }
                    />
                    <span>
                      {s.label}
                      <span className="setting-desc">{s.about}</span>
                    </span>
                  </label>
                ))}
                <span className="small muted">With no job ticked, local AI is off.</span>
              </fieldset>
              <button
                type="button"
                className="btn"
                disabled={off || !address.trim() || !name.trim()}
                onClick={() => void save()}
              >
                Save
              </button>
              {!canChange && <span className="setting-desc">Only an owner or admin can change this.</span>}
              {(busy || note) && (
                <span className={`setting-desc ${note && !note.ok ? 'callout-warn' : ''}`} role="status">
                  {busy ?? note?.text}
                </span>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
