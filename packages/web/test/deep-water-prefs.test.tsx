import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PrefsProvider, usePrefs } from '../src/shell/prefs';

function Preferences() {
  const { prefs, set } = usePrefs();
  return (
    <>
      <output data-testid="theme">{prefs.theme}</output>
      <output data-testid="density">{prefs.density}</output>
      <output data-testid="calm">{String(prefs.calm)}</output>
      <button type="button" onClick={() => set({ theme: 'system' })}>
        Use system
      </button>
    </>
  );
}
const mount = () =>
  render(
    <PrefsProvider>
      <Preferences />
    </PrefsProvider>,
  );
beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('data-theme');
});

describe('Deep water appearance migration', () => {
  it('opens a fresh browser in the selected navy appearance', () => {
    mount();
    expect(screen.getByTestId('theme').textContent).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
  });
  it('adopts navy for the old automatic system default and retains other preferences', () => {
    localStorage.setItem('fw.prefs.v1', JSON.stringify({ theme: 'system', density: 'compact', calm: true }));
    mount();
    expect(screen.getByTestId('theme').textContent).toBe('dark');
    expect(screen.getByTestId('density').textContent).toBe('compact');
    expect(screen.getByTestId('calm').textContent).toBe('true');
  });
  it('retains an existing explicit light appearance', () => {
    localStorage.setItem('fw.prefs.v1', JSON.stringify({ theme: 'light' }));
    mount();
    expect(document.documentElement.dataset.theme).toBe('light');
  });
  it('keeps a new system choice across reloads instead of migrating it again', () => {
    localStorage.setItem('fw.prefs.v1', JSON.stringify({ theme: 'system' }));
    const first = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Use system' }));
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
    first.unmount();
    mount();
    expect(screen.getByTestId('theme').textContent).toBe('system');
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
  });
  it('uses navy when saved preferences cannot be read', () => {
    localStorage.setItem('fw.prefs.v2', '{');
    mount();
    expect(document.documentElement.dataset.theme).toBe('dark');
  });
});
