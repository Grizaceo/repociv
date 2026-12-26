// What the pending, task and Kanban panels put in the page. These call the
// panels' own functions: earlier versions tested copies of them, so a broken
// panel still passed.
import { afterEach, describe, expect, it } from 'vitest';
import type { HarnessDescriptor } from '../harnessRegistry.ts';
import { harnessCard } from './harnessPanel.ts';
import { kanbanHtml, type KanbanBoard } from './kanbanPanel.ts';
import { setEditingId, setExpandedId, type PendingItem } from './pendingPanel/state.ts';
import { renderItem } from './pendingPanel/templates.ts';
import { taskRow, type Task } from './taskPanel.ts';

const HOSTILE = `"><img src=x onerror='alert(1)'>&`;
const SAFE = '&quot;&gt;&lt;img src=x onerror=&#39;alert(1)&#39;&gt;&amp;';

function board(tasks: Partial<KanbanBoard['columns'][string][number]>[]): KanbanBoard {
  const card = {
    id: 't',
    title: 'Tarea',
    status: 'ready',
    assignee: '',
    priority: 0,
    created_at: 0,
    started_at: null,
    completed_at: null,
    last_failure_error: null,
    consecutive_failures: 0,
  };
  return {
    slug: 'demo',
    name: 'Demo',
    active: true,
    available: true,
    columns: { ready: tasks.map((t) => ({ ...card, ...t })), done: [], raro: [card] },
  };
}

describe('Kanban panel', () => {
  it('shows a column per status with tasks, in Spanish when known', () => {
    const html = kanbanHtml(board([{}, {}]), [], '');
    expect(html).toContain('<span class="kb-column-label">Listo</span>');
    expect(html).toContain('<span class="kb-column-count">2</span>');
    expect(html).toContain('<span class="kb-column-label">raro</span>');
    expect(html).not.toContain('Hecho');
  });

  it('shows assignee, priority and failures only when a task has them', () => {
    expect(kanbanHtml(board([{}]), [], '')).not.toMatch(/kb-assignee|kb-prio|kb-fail/);
    const html = kanbanHtml(
      board([
        { assignee: 'main', priority: 3, consecutive_failures: 2, last_failure_error: 'timeout' },
      ]),
      [],
      '',
    );
    expect(html).toContain('<span class="kb-assignee">main</span>');
    expect(html).toContain('<span class="kb-prio">3</span>');
    expect(html).toContain('title="timeout">✗2</span>');
  });

  it('lists the boards with their totals and selects the open one', () => {
    const html = kanbanHtml(
      board([]),
      [
        { slug: 'demo', name: 'Demo', counts: { ready: 2, done: 5 } },
        { slug: 'otro', name: 'Otro', counts: {} },
      ],
      '',
    );
    expect(html).toContain('<option value="demo" selected>Demo (7)</option>');
    expect(html).toContain('<option value="otro" >Otro (0)</option>');
  });

  it('says why there is no board, and keeps the last one next to an error', () => {
    expect(kanbanHtml(null, [], '')).toContain('Cargando');
    expect(kanbanHtml(null, [], 'HTTP 500')).toContain('No se pudo cargar Kanban: HTTP 500');
    expect(kanbanHtml({ ...board([]), available: false }, [], '')).toContain('no disponible');
    expect(kanbanHtml(board([{}]), [], 'HTTP 500')).toMatch(/kb-error.*HTTP 500[\s\S]*Tarea/);
  });

  it('escapes everything that comes from Hermes', () => {
    const b = board([
      {
        title: HOSTILE,
        assignee: HOSTILE,
        consecutive_failures: 1,
        last_failure_error: HOSTILE,
      },
    ]);
    b.name = HOSTILE;
    const html = kanbanHtml(b, [{ slug: HOSTILE, name: HOSTILE, counts: {} }], HOSTILE);
    expect(html).not.toContain('<img');
    expect(html.split(SAFE)).toHaveLength(8);
  });
});

describe('task panel', () => {
  const task = (over: Partial<Task> = {}): Task => ({
    key: 'repo::1',
    repo: 'repo',
    issueId: 'issue-1',
    phase: 'executing',
    stepCurrent: 2,
    stepCount: 5,
    startedAt: '',
    updatedAt: '',
    ...over,
  });

  it('shows progress, and a dash when the total is unknown or zero', () => {
    expect(taskRow(task())).toContain('width:40%');
    expect(taskRow(task())).toContain('>2/5</span>');
    for (const over of [{ stepCount: null }, { stepCurrent: null }, { stepCount: 0 }]) {
      expect(taskRow(task(over))).toContain('<span class="task-progress-na">—</span>');
    }
  });

  it('shows how long ago it started', () => {
    const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();
    expect(taskRow(task())).toContain('<td class="task-age">—</td>');
    expect(taskRow(task({ startedAt: ago(5) }))).toMatch(/task-age">[456]s</);
    expect(taskRow(task({ startedAt: ago(180) }))).toContain('task-age">3m<');
    expect(taskRow(task({ startedAt: ago(7200) }))).toContain('task-age">2h<');
    expect(taskRow(task({ updatedAt: ago(180) }))).toContain('task-age">3m<');
  });

  it('offers to cancel only a task that can still stop', () => {
    for (const phase of ['executing', 'queued', 'circuit_open']) {
      expect(taskRow(task({ phase }))).toContain('task-btn-cancel');
    }
    for (const phase of ['complete', 'failed', 'cancelled']) {
      expect(taskRow(task({ phase }))).not.toContain('task-btn-cancel');
    }
  });

  it('escapes the repo, issue, phase and key', () => {
    const row = taskRow(task({ key: HOSTILE, repo: HOSTILE, issueId: HOSTILE, phase: HOSTILE }));
    expect(row).not.toContain('<img');
    expect(row).toContain(`data-key="${SAFE}"`);
  });
});

describe('pending panel', () => {
  const item: PendingItem = {
    id: '022',
    title: 'Revisar',
    priority: 'ALTA',
    state: '🟡',
    stateText: 'en progreso',
    detail: 'línea 1\nlínea 2',
  };
  afterEach(() => {
    setExpandedId(null);
    setEditingId(null);
  });

  it('selects the current state and shows the detail only when open', () => {
    expect(renderItem(item)).toContain('<option value="🟡" selected>');
    expect(renderItem(item)).not.toContain('pending-detail');
    setExpandedId('022');
    expect(renderItem(item)).toContain('línea 1<br>línea 2');
  });

  it('opens the edit form with the current values', () => {
    setEditingId('022');
    const html = renderItem(item);
    expect(html).toContain('class="edit-title" value="Revisar"');
    expect(html).toContain('<option value="ALTA" selected>');
  });

  it('escapes the id, title and detail', () => {
    setExpandedId(HOSTILE);
    setEditingId(HOSTILE);
    const html = renderItem({ ...item, id: HOSTILE, title: HOSTILE, detail: HOSTILE });
    expect(html).not.toContain('<img');
    expect(html).toContain(`<div class="pending-detail">${SAFE}</div>`);
  });
});

describe('harness panel', () => {
  const harness = (over: Partial<HarnessDescriptor> = {}): HarnessDescriptor => ({
    id: 'hermes-local',
    label: 'Hermes',
    kind: 'agent_runtime',
    trustLevel: 'local_cli',
    transport: 'cli',
    health: { kind: 'static', status: 'healthy' },
    recoveryModes: ['copy_command'],
    allowedActions: [],
    blockedActions: [],
    ...over,
  });

  it('shows the health the registry reports', () => {
    const icon = (health: HarnessDescriptor['health']) =>
      /hp-health">(.+?)</.exec(harnessCard(harness({ health })))![1];
    expect(icon({ kind: 'static', status: 'healthy' })).toBe('✔');
    expect(icon({ kind: 'static', status: 'degraded' })).toBe('⚠');
    expect(icon({ kind: 'static', status: 'unhealthy' })).toBe('✘');
    expect(icon({ kind: 'static', status: 'n/a' })).toBe('—');
    expect(icon({ kind: 'command' })).toBe('⌘');
  });

  it('offers recovery only when the harness has a way back', () => {
    expect(harnessCard(harness())).toContain('hp-btn--recover');
    expect(harnessCard(harness({ recoveryModes: [] }))).toContain('sin recovery');
    expect(harnessCard(harness({ recoveryModes: ['no_recovery_available'] }))).toContain(
      'sin recovery',
    );
  });

  it('escapes the names', () => {
    expect(harnessCard(harness({ id: HOSTILE, label: HOSTILE }))).not.toContain('<img');
  });
});
