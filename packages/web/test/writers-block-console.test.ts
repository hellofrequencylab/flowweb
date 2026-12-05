import { afterEach, expect, it } from 'vitest';
import { readPage } from '../src/console/console-model';

afterEach(() => {
  document.body.replaceChildren();
  history.replaceState(null, '', '/');
});

it('keeps private editorial text out of general console context', () => {
  history.replaceState(null, '', '/apps/writers-block');
  document.body.innerHTML = '<main><h1>Private title</h1><p>Unpublished draft</p></main>';
  expect(readPage()).toEqual({ heading: 'Writers Block', text: '' });
});
