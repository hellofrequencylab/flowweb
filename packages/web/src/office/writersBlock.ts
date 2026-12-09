// FW-C-231: a Writer's finished to-do opens in Writer's Block as a new piece. The browser saves it through the
// app's own create call (POST /v1/apps/writers-block/projects), as the person, so nothing is written for them
// that they did not press for. The piece starts as a draft with the result as its one section.
import { emptyBrief, projectsPath, request, section } from '../apps/writing-model';

/** The piece's title: the result's first '# ' line, else the to-do's name. */
export function pieceTitle(result: string, fallback: string): string {
  const m = /^#\s+(.+)$/m.exec(result);
  return (m?.[1] ?? fallback).trim().slice(0, 200) || 'From the Office';
}

/** Saves the result as a new Writer's Block draft and answers its title. */
export async function saveToWritersBlock(result: string, fallback: string): Promise<string> {
  const title = pieceTitle(result, fallback);
  const text = result.replace(/^#\s+.+\n+/, '');
  const content = {
    type: 'writers-block',
    format: 'essay',
    frameworkVersion: 1,
    source: 'draft',
    status: 'draft',
    brief: { ...emptyBrief },
    sections: [section('Draft', '', text)],
    original: text,
  };
  await request<unknown>(projectsPath, 'POST', { title, content });
  return title;
}
