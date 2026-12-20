// The shape list of AgDR-0005 (137 shapes). `zz` stands for a gated command. The recorded result
// of GNU bash 5.2.21 for each shape is in `bash-5.2.21.json` (see `record.mjs`).
// Entry: [id, source, note]
import { SHAPES as PART_A } from './shapes-a.js';
import { SHAPES2 as PART_B } from './shapes-b.js';

export const SHAPES = [...PART_A, ...PART_B];
