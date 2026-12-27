// Shape of a harness descriptor as the bridge serves it (server/harness_registry.py,
// which loads and validates shared/harness-registry.json).

type HarnessKind = 'reference' | 'agent_runtime' | 'sandbox' | 'local_cli' | 'bridge';

type HarnessTransport = 'none' | 'cli' | 'http' | 'plugin' | 'sandbox';

type TrustLevel =
  'reference_only' | 'read_only' | 'local_cli' | 'sandboxed' | 'privileged_external';

type RecoveryMode = 'copy_command' | 'tmux_attach' | 'view_logs' | 'no_recovery_available';

interface RecoveryDescriptor {
  cwd?: string;
  command?: string;
  session?: string;
  notes?: string[];
}

interface HarnessHealth {
  kind: 'static' | 'command' | 'http';
  status?: string;
  command?: string;
  url?: string;
}

export interface HarnessDescriptor {
  id: string;
  label: string;
  kind: HarnessKind;
  trustLevel: TrustLevel;
  transport: HarnessTransport;
  health: HarnessHealth;
  recoveryModes: RecoveryMode[];
  allowedActions: string[];
  blockedActions: string[];
  recovery?: Record<string, RecoveryDescriptor>;
}
