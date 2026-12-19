// The product name has one source, brand/name.txt, shared with the contracts. The web
// build replaces this module with the text, because a browser cannot read the file.
import { readFileSync } from 'node:fs';

export const NAME = readFileSync(new URL('../../brand/name.txt', import.meta.url), 'utf8');
