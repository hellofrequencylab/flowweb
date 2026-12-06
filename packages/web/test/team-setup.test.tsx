import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { Team, TeamMember, TeamSetup } from '../src/api/types';
import { TeamSetupPanel } from '../src/team/TeamSetupPanel';

const team: Team = {
  key: 'test',
  brand: 'Test',
  label: 'Test',
  members: [
    { id: 'ceo', title: 'CEO', name: 'CEO', voice: null, enabled: true, reports_to: null } as TeamMember,
    {
      id: 'coo',
      title: 'COO',
      name: 'Example COO',
      voice: null,
      enabled: true,
      reports_to: 'ceo',
    } as TeamMember,
  ],
};
const setup: TeamSetup = {
  revision: 4,
  brief: { handoff: 'Host has not scheduled an event' },
  mood: { warmth: '4', age: '45–59' },
  profiles: { ceo: { warmth: '5' }, coo: { result: 'Confirm the host’s availability.' } },
  can_undo: true,
};

afterEach(cleanup);

it('saves only changed brief fields and shows manager inheritance in the role survey', () => {
  const save = vi.fn(async () => {});
  render(<TeamSetupPanel team={team} setup={setup} busy={false} save={save} />);
  fireEvent.click(screen.getByRole('button', { name: 'Business brief' }));
  fireEvent.change(screen.getByLabelText(/what are you building/i), {
    target: { value: 'Neighborhood events' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save business brief' }));
  expect(save).toHaveBeenCalledWith('ceo', {
    setup: { kind: 'brief', revision: 4, fields: { offer: 'Neighborhood events' } },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Role surveys' }));
  fireEvent.change(screen.getByLabelText('Team member'), { target: { value: 'coo' } });
  expect(screen.getByText('Inherit · 5 (CEO)')).toBeTruthy();
  expect(screen.getByText('Inherit · 45–59 (Business default)')).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/what first result/i), {
    target: { value: 'Publish a readiness report.' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Save role survey' }));
  expect(save).toHaveBeenCalledWith('coo', {
    setup: { kind: 'profile', revision: 4, fields: { result: 'Publish a readiness report.' } },
  });
});

it('previews mood, submits selected overrides and undo, and rehearses without saving', () => {
  const save = vi.fn(async () => {});
  render(<TeamSetupPanel team={team} setup={setup} busy={false} save={save} />);
  fireEvent.click(screen.getByRole('button', { name: 'Team vibe' }));
  fireEvent.change(screen.getByLabelText('Default fictional age range'), { target: { value: '60+' } });
  expect(screen.getByText(/45–59 → 60\+/)).toBeTruthy();
  fireEvent.click(screen.getByLabelText('CEO', { selector: 'input' }));
  fireEvent.click(screen.getByRole('button', { name: 'Apply team vibe' }));
  expect(save).toHaveBeenCalledWith('ceo', {
    setup: { kind: 'mood', revision: 4, fields: expect.objectContaining({ age: '60+' }), include: ['ceo'] },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Undo mood change' }));
  expect(save).toHaveBeenLastCalledWith('ceo', { setup: { kind: 'undo', revision: 4 } });
  save.mockClear();
  fireEvent.click(screen.getByRole('button', { name: 'Rehearsal' }));
  fireEvent.click(screen.getByRole('button', { name: 'Preview rehearsal' }));
  expect(screen.getByText(/Example COO: Confirm the host’s availability/)).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
});
