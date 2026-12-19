import { lstatSync } from 'node:fs';
import { join } from 'node:path';

export const EMPLOYEE_DISPATCH_FENCE = 'employee-dispatch-unified.fence';

// The presence of the fence, not its contents, blocks a legacy launch. A
// partially written file must not allow two schedulers to claim the same job.
export function hasUnifiedDispatchFence(serviceDir) {
  try {
    lstatSync(join(serviceDir, EMPLOYEE_DISPATCH_FENCE));
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

export function assertLegacyDispatchMayStart(serviceDir) {
  if (hasUnifiedDispatchFence(serviceDir)) {
    throw new Error('Legacy Pi dispatch is fenced; do not launch another job writer.');
  }
}
