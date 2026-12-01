import { stepsForKm } from './kilometre.ts';

export interface Prompt { say: string; sub: string; answer?: () => string }

export const PROMPTS: Prompt[] = [
  { say: 'Walk five steps.', sub: 'Walk sideways across the camera. Wait for the green tick.' },
  { say: 'Take small steps. Your step is now 0.25 m. How many steps would 1 km need?', sub: 'Think first, then show the answer.', answer: () => `${stepsForKm(0.25)} steps` },
  { say: 'Walk across the room 15 times.', sub: 'Watch the class total fill up the kilometre.' },
  { say: 'How long would 1 km take at this pace?', sub: 'Look at the last line of your card.' },
];
