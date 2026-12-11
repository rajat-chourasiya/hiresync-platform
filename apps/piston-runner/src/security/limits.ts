export const TIMEOUT_MS = Number(process.env.PISTON_TIMEOUT_MS) || 10000;
export const RUN_TIMEOUT_MS = Number(process.env.PISTON_RUN_TIMEOUT_MS) || 3000;
export const MAX_MEMORY_BYTES = (Number(process.env.PISTON_MAX_MEMORY_MB) || 256) * 1024 * 1024;
export const MAX_CONCURRENT_EXECUTIONS = Number(process.env.PISTON_MAX_CONCURRENT) || 10;

export const LANGUAGE_LIMITS: Record<string, { runTimeoutMs: number; maxMemoryBytes: number }> = {
  java: {
    runTimeoutMs: Number(process.env.PISTON_JAVA_RUN_TIMEOUT_MS) || 5000,
    maxMemoryBytes: (Number(process.env.PISTON_JAVA_MAX_MEMORY_MB) || 512) * 1024 * 1024,
  },
  cpp: {
    runTimeoutMs: Number(process.env.PISTON_CPP_RUN_TIMEOUT_MS) || RUN_TIMEOUT_MS,
    maxMemoryBytes: (Number(process.env.PISTON_CPP_MAX_MEMORY_MB) || 256) * 1024 * 1024,
  },
};

export function getLimitsForLanguage(language: string) {
  return (
    LANGUAGE_LIMITS[language] ?? {
      runTimeoutMs: RUN_TIMEOUT_MS,
      maxMemoryBytes: MAX_MEMORY_BYTES,
    }
  );
}
