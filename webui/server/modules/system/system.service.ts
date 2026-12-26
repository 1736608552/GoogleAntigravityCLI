import fs from 'node:fs';
import path from 'node:path';

type SystemUpdateCommandResult = {
  exitCode: number | null;
  output: string;
  errorOutput: string;
};

type AntigravityCliStatus = {
  installed: boolean;
  binaryPath: string | null;
  version: string | null;
};

const ANTIGRAVITY_CLI_INSTALL_COMMAND = 'curl -fsSL https://antigravity.google/cli/install.sh | bash';

function findAntigravityCandidates(appRoot: string, homeDirectory: string, env: NodeJS.ProcessEnv): string[] {
  const candidates: string[] = [];
  if (env.AGY_BIN?.trim()) {
    candidates.push(env.AGY_BIN.trim());
  }
  const parentRoot = path.dirname(appRoot);
  const isIndependentPackage = Boolean(
    env.TRIM_APPDEST?.trim() ||
    env.TRIM_PKGHOME?.trim() ||
    env.TRIM_PKGVAR?.trim(),
  );
  candidates.push(
    path.join(parentRoot, 'bin', 'antigravity'),
    path.join(parentRoot, 'bin', 'agy'),
    ...(!isIndependentPackage
      ? [
          '/vol1/@apphome/GoogleAntigravityCLI/bin/antigravity',
          '/vol1/@apphome/GoogleAntigravityCLI/bin/agy',
        ]
      : []),
    path.join(homeDirectory, '.local', 'bin', 'agy'),
    path.join(homeDirectory, '.local', 'bin', 'antigravity'),
    'antigravity',
    'agy',
  );
  return Array.from(new Set(candidates));
}

function isExecutableFile(target: string): boolean {
  try {
    return fs.existsSync(target) && fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

type SystemUpdateDependencies = {
  appRoot: string;
  homeDirectory: string;
  installMode: 'git' | 'npm';
  isPlatform: boolean;
  environment: NodeJS.ProcessEnv;
  runShellCommand(
    command: string,
    workingDirectory: string,
    environment: NodeJS.ProcessEnv,
    onOutput: (output: string) => void,
    onErrorOutput: (errorOutput: string) => void,
  ): Promise<SystemUpdateCommandResult>;
  logInfo(message: string, detail?: string): void;
  logError(message: string, detail?: string): void;
};

/**
 * Creates the update and Antigravity CLI management workflow used by the system
 * module and its focused tests. Runtime-specific process spawning stays behind
 * the injected command adapter.
 */
export function createSystemUpdateService(dependencies: SystemUpdateDependencies) {
  const checkAntigravityCli = async (): Promise<AntigravityCliStatus> => {
    const candidates = findAntigravityCandidates(
      dependencies.appRoot,
      dependencies.homeDirectory,
      dependencies.environment,
    );

    for (const candidate of candidates) {
      const isPathLike = candidate.includes(path.sep);
      if (isPathLike && !isExecutableFile(candidate)) {
        continue;
      }

      try {
        const result = await dependencies.runShellCommand(
          isPathLike ? `"${candidate.replace(/"/g, '\\"')}" --version` : `${candidate} --version`,
          dependencies.homeDirectory,
          dependencies.environment,
          () => undefined,
          () => undefined,
        );
        if (result.exitCode === 0) {
          const version = (result.output || result.errorOutput || '').trim().split('\n')[0]?.trim() || null;
          return {
            installed: true,
            binaryPath: candidate,
            version,
          };
        }
      } catch {
        // Continue probing the next candidate.
      }

      if (isPathLike && isExecutableFile(candidate)) {
        return {
          installed: true,
          binaryPath: candidate,
          version: null,
        };
      }
    }

    return {
      installed: false,
      binaryPath: null,
      version: null,
    };
  };

  return {
    checkAntigravityCli,

    /** Downloads and installs the official Antigravity CLI, then re-checks status. */
    async installAntigravityCli() {
      dependencies.logInfo('Starting official Antigravity CLI installation...');
      try {
        const result = await dependencies.runShellCommand(
          ANTIGRAVITY_CLI_INSTALL_COMMAND,
          dependencies.homeDirectory,
          dependencies.environment,
          (output) => dependencies.logInfo('Antigravity install output:', output),
          (errorOutput) => dependencies.logError('Antigravity install error:', errorOutput),
        );

        const status = await checkAntigravityCli();
        if (result.exitCode === 0 && status.installed) {
          return {
            success: true as const,
            ...status,
            output: result.output || 'Antigravity CLI installed successfully',
          };
        }

        return {
          success: false as const,
          ...status,
          error: result.exitCode === 0
            ? '安装脚本执行完成，但尚未检测到 Antigravity CLI 可执行文件'
            : 'Antigravity CLI 自动安装失败',
          output: result.output,
          errorOutput: result.errorOutput,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        dependencies.logError('Antigravity install error:', message);
        return {
          success: false as const,
          installed: false,
          binaryPath: null,
          version: null,
          error: message,
        };
      }
    },

    /** Selects and executes the correct update workflow for this installation. */
    async updateSystem() {
      const updateCommand = dependencies.isPlatform
        ? 'npm run update:platform'
        : dependencies.installMode === 'git'
          ? 'git checkout main && git pull && npm install'
          : 'npm install -g @cloudcli-ai/cloudcli@latest';
      const workingDirectory = dependencies.isPlatform || dependencies.installMode === 'git'
        ? dependencies.appRoot
        : dependencies.homeDirectory;

      dependencies.logInfo('Starting system update from directory:', workingDirectory);

      try {
        const result = await dependencies.runShellCommand(
          updateCommand,
          workingDirectory,
          dependencies.environment,
          (output) => dependencies.logInfo('Update output:', output),
          (errorOutput) => dependencies.logError('Update error:', errorOutput),
        );

        if (result.exitCode === 0) {
          return {
            success: true as const,
            output: result.output || 'Update completed successfully',
            message: 'Update completed. Please restart the server to apply changes.',
          };
        }

        return {
          success: false as const,
          error: 'Update command failed',
          output: result.output,
          errorOutput: result.errorOutput,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        dependencies.logError('Update process error:', message);
        return {
          success: false as const,
          error: message,
        };
      }
    },
  };
}
