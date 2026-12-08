import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { HardwareSnapshot } from '../types.ts';

const execFileAsync = promisify(execFile);
export const HARDWARE_SAMPLE_INTERVAL_SECONDS = 5;

interface HardwareReading {
  vramUsedMiB: number | null;
  vramTotalMiB: number | null;
  gpuUtilPercent: number | null;
  ramUsedBytes: number | null;
  ramTotalBytes: number | null;
  ramAvailBytes: number | null;
  cpuTotalTicks: number | null;
  cpuIdleTicks: number | null;
}

interface CpuCounters {
  total: number;
  idle: number;
}

export interface HardwareMonitor {
  stop(): Promise<HardwareSnapshot>;
}

const REMOTE_SAMPLE_COMMAND = [
  'nvidia-smi --query-gpu=utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits 2>/dev/null || true',
  "free -b | awk 'NR==2{print $2\" \"$3\" \"$7}'",
  "awk '/^cpu /{total=$2+$3+$4+$5+$6+$7+$8; print total, $5+$6}' /proc/stat",
].join(' ; printf "\\n---\\n" ; ');

export function parseHardwareReading(stdout: string): HardwareReading | null {
  const [gpuOutput, memoryOutput, cpuOutput] = stdout.split('---').map((part) => part.trim());
  if (gpuOutput === undefined || memoryOutput === undefined || cpuOutput === undefined) return null;

  const gpuRows = gpuOutput
    .split(/\r?\n/)
    .map((line) => line.split(',').map((value) => Number.parseFloat(value.trim())))
    .filter((row) => row.length === 3 && row.every(Number.isFinite));
  const gpuUtilPercent = gpuRows.length > 0
    ? gpuRows.reduce((total, row) => total + row[0]!, 0) / gpuRows.length
    : null;
  const vramUsedMiB = gpuRows.length > 0
    ? gpuRows.reduce((total, row) => total + row[1]!, 0)
    : null;
  const vramTotalMiB = gpuRows.length > 0
    ? gpuRows.reduce((total, row) => total + row[2]!, 0)
    : null;

  const memory = memoryOutput.split(/\s+/).map((value) => Number.parseFloat(value));
  const ramTotalBytes = memory.length === 3 && memory.every(Number.isFinite) ? memory[0]! : null;
  const ramUsedBytes = ramTotalBytes === null ? null : memory[1]!;
  const ramAvailBytes = ramTotalBytes === null ? null : memory[2]!;

  const cpu = cpuOutput.split(/\s+/).map((value) => Number.parseFloat(value));
  const cpuTotalTicks = cpu.length === 2 && cpu.every(Number.isFinite) ? cpu[0]! : null;
  const cpuIdleTicks = cpuTotalTicks === null ? null : cpu[1]!;

  if (
    gpuUtilPercent === null &&
    ramTotalBytes === null &&
    cpuTotalTicks === null
  ) {
    return null;
  }

  return {
    vramUsedMiB,
    vramTotalMiB,
    gpuUtilPercent,
    ramUsedBytes,
    ramTotalBytes,
    ramAvailBytes,
    cpuTotalTicks,
    cpuIdleTicks,
  };
}

function emptySnapshot(
  measurementWindow: HardwareSnapshot['measurementWindow'],
  telemetryStatus: HardwareSnapshot['telemetryStatus'],
): HardwareSnapshot {
  return {
    vramUsedMiB: null,
    vramTotalMiB: null,
    ramUsedGiB: null,
    ramTotalGiB: null,
    ramAvailGiB: null,
    gpuUtilAvgPercent: null,
    gpuUtilPeakPercent: null,
    cpuUtilAvgPercent: null,
    cpuUtilPeakPercent: null,
    sampleCount: 0,
    sampleIntervalSeconds: HARDWARE_SAMPLE_INTERVAL_SECONDS,
    sampleDurationSeconds: 0,
    measurementWindow,
    telemetryStatus,
  };
}

function average(values: number[]): number | null {
  return values.length > 0
    ? values.reduce((total, value) => total + value, 0) / values.length
    : null;
}

function peak(values: number[]): number | null {
  return values.length > 0 ? Math.max(...values) : null;
}

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value));
}

export function startHardwareMonitor(sshHost: string | null): HardwareMonitor {
  if (!sshHost) {
    const disabled = emptySnapshot('disabled', 'disabled');
    return { stop: async () => disabled };
  }

  const startedAt = Date.now();
  const gpuUtilSamples: number[] = [];
  const cpuUtilSamples: number[] = [];
  const vramUsedSamples: number[] = [];
  const ramUsedSamples: number[] = [];
  const ramAvailSamples: number[] = [];
  let latestVramTotal: number | null = null;
  let latestRamTotalBytes: number | null = null;
  let previousCpu: CpuCounters | null = null;
  let sampleCount = 0;
  let failedSamples = 0;
  let warned = false;
  let pendingSample: Promise<void> | null = null;

  const sample = (): Promise<void> => {
    if (pendingSample) return pendingSample;

    pendingSample = (async () => {
      try {
        const { stdout } = await execFileAsync('ssh', [sshHost, REMOTE_SAMPLE_COMMAND], {
          timeout: 10_000,
        });
        const reading = parseHardwareReading(stdout);
        if (!reading) {
          throw new Error('Remote telemetry output was empty or invalid');
        }

        sampleCount += 1;
        if (reading.gpuUtilPercent !== null) gpuUtilSamples.push(reading.gpuUtilPercent);
        if (reading.vramUsedMiB !== null) vramUsedSamples.push(reading.vramUsedMiB);
        if (reading.vramTotalMiB !== null) latestVramTotal = reading.vramTotalMiB;
        if (reading.ramUsedBytes !== null) ramUsedSamples.push(reading.ramUsedBytes);
        if (reading.ramAvailBytes !== null) ramAvailSamples.push(reading.ramAvailBytes);
        if (reading.ramTotalBytes !== null) latestRamTotalBytes = reading.ramTotalBytes;

        if (reading.cpuTotalTicks !== null && reading.cpuIdleTicks !== null) {
          if (previousCpu) {
            const totalDelta = reading.cpuTotalTicks - previousCpu.total;
            const idleDelta = reading.cpuIdleTicks - previousCpu.idle;
            if (totalDelta > 0 && idleDelta >= 0) {
              cpuUtilSamples.push(clampPercent((1 - idleDelta / totalDelta) * 100));
            }
          }
          previousCpu = { total: reading.cpuTotalTicks, idle: reading.cpuIdleTicks };
        }
      } catch {
        failedSamples += 1;
        if (!warned) {
          console.warn('[WARN] Remote hardware sampling failed; report metrics may be incomplete.');
          warned = true;
        }
      } finally {
        pendingSample = null;
      }
    })();

    return pendingSample;
  };

  const timer = setInterval(() => {
    void sample();
  }, HARDWARE_SAMPLE_INTERVAL_SECONDS * 1000);
  timer.unref();
  void sample();

  return {
    stop: async () => {
      clearInterval(timer);
      if (pendingSample) await pendingSample;

      const hasSamples = sampleCount > 0;
      const hasAllMetrics =
        vramUsedSamples.length > 0 &&
        gpuUtilSamples.length > 0 &&
        ramUsedSamples.length > 0 &&
        cpuUtilSamples.length > 0;
      const telemetryStatus: HardwareSnapshot['telemetryStatus'] =
        !hasSamples
          ? 'unavailable'
          : failedSamples > 0 || !hasAllMetrics
            ? 'partial'
            : 'available';
      const snapshot = emptySnapshot(
        hasSamples ? 'full_run' : 'unavailable',
        telemetryStatus,
      );
      const peakRamUsedBytes = peak(ramUsedSamples);

      return {
        ...snapshot,
        vramUsedMiB: peak(vramUsedSamples),
        vramTotalMiB: latestVramTotal,
        ramUsedGiB: peakRamUsedBytes === null
          ? null
          : peakRamUsedBytes / 1024 ** 3,
        ramTotalGiB: latestRamTotalBytes === null
          ? null
          : latestRamTotalBytes / 1024 ** 3,
        ramAvailGiB: ramAvailSamples.length > 0
          ? Math.min(...ramAvailSamples) / 1024 ** 3
          : null,
        gpuUtilAvgPercent: average(gpuUtilSamples),
        gpuUtilPeakPercent: peak(gpuUtilSamples),
        cpuUtilAvgPercent: average(cpuUtilSamples),
        cpuUtilPeakPercent: peak(cpuUtilSamples),
        sampleCount,
        sampleDurationSeconds: Number(((Date.now() - startedAt) / 1000).toFixed(1)),
      };
    },
  };
}
