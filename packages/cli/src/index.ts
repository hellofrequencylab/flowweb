export const PACKAGE = '@fw/cli';

export {
  ClientUnavailableError,
  type CoreClient,
  type CoreClientFactory,
  type CoreClientOptions,
  type DoctorReport,
  findProviders,
  findWorkspaceRoot,
  type GcReport,
  loadCoreClientFactory,
  type ProviderDecl,
} from './client.ts';
export { aliasOf, COMMANDS, EVERYDAY, helpText, main, shortHelpText } from './main.ts';
export { EXIT, exitCodeFor, type Io, invocationCwd, POLICY_CODES, toCliError } from './output.ts';
