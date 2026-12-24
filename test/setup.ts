import { DEFAULT_CONFIG } from '../src/shared/types';

// The tests written before 0.8 describe the separate bees. The Lead bee (the default for users)
// has its own tests, which switch it on themselves.
DEFAULT_CONFIG.beeMode = 'separate';
