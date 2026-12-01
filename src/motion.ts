import { Pedometer } from './core/pedometer.ts';

/** Feeds devicemotion into a pedometer. iOS needs the permission asked from a tap. */
export async function startMotion(pedometer: Pedometer, onStep: () => void): Promise<() => void> {
  const ctor = (window as unknown as { DeviceMotionEvent?: { requestPermission?: () => Promise<string> } }).DeviceMotionEvent;
  if (typeof ctor?.requestPermission === 'function' && (await ctor.requestPermission()) !== 'granted') throw new Error('Motion permission was not granted.');
  const handler = (e: DeviceMotionEvent) => {
    const a = e.accelerationIncludingGravity;
    if (!a || a.x == null || a.y == null || a.z == null) return;
    if (pedometer.push({ t: performance.now(), x: a.x, y: a.y, z: a.z })) onStep();
  };
  window.addEventListener('devicemotion', handler);
  return () => window.removeEventListener('devicemotion', handler);
}
