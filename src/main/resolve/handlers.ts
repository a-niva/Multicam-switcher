// export:* channels. TODO lot E: write <name>.plan.json + <name>.otio into
// <folder of angle 1>\Multicam_Export\, install Multicam_Import.py, launch it the way
// docs/DECISIONS.md says, report progress via 'export:progress' (PLAN §9).
// Lot E edits only this file and new files under src/main/resolve/ (+ resolve-bridge/).
//
// The mock only computes the folder, emits fake progress and returns the instruction.

import { dirname, join } from 'node:path';
import type { InvokeHandlers, MainContext } from '../../shared/ipc';

export function createResolveHandlers(ctx: MainContext): InvokeHandlers<'export:resolve'> {
  return {
    'export:resolve': async (plan) => {
      const first = plan.sources.find((s) => s.angle === 1) ?? plan.sources[0];
      if (!first) throw new Error('Aucun angle à exporter.');
      const folder = join(dirname(first.path), 'Multicam_Export');
      const steps = ['Écriture du plan', 'Écriture de l’OTIO', 'Installation du script'];
      for (let i = 0; i < steps.length; i++) {
        ctx.send('export:progress', { step: steps[i], progress: i / steps.length });
        await new Promise((r) => setTimeout(r, 150));
      }
      ctx.send('export:progress', { step: 'Terminé', progress: 1 });
      return { folder, instruction: 'Dans Resolve : Workspace > Scripts > Multicam Import' };
    }
  };
}
