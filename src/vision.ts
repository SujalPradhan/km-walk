import type { PoseLandmarker } from '@mediapipe/tasks-vision';
import type { Lm, PoseFrame } from './core/types.ts';

const BASE = import.meta.env.BASE_URL;
const WASM = `${BASE}mediapipe/wasm`;
const POSE_MODEL = `${BASE}models/pose_landmarker_lite.task`;

type Vision = typeof import('@mediapipe/tasks-vision');
type Files = Awaited<ReturnType<Vision['FilesetResolver']['forVisionTasks']>>;

/** Runs the pose landmarker on a video element, on the GPU when it can and the CPU when it cannot. */
export class Tracker {
  delegate: 'GPU' | 'CPU' | '' = '';
  frames = 0;
  private vision: Vision | null = null;
  private files: Files | null = null;
  private pose: PoseLandmarker | null = null;
  private lastTs = 0;

  private ts(now: number) {
    this.lastTs = Math.max(this.lastTs + 1, Math.round(now));
    return this.lastTs;
  }

  private make(gpu: boolean) {
    return this.vision!.PoseLandmarker.createFromOptions(this.files!, {
      baseOptions: { modelAssetPath: POSE_MODEL, delegate: gpu ? 'GPU' : 'CPU' },
      runningMode: 'VIDEO',
      numPoses: 1,
    });
  }

  async load() {
    this.vision ??= await import('@mediapipe/tasks-vision');
    this.files ??= await this.vision.FilesetResolver.forVisionTasks(WASM);
    if (this.pose) return;
    try {
      this.pose = await this.make(true);
      this.delegate = 'GPU';
    } catch {
      this.pose = await this.make(false);
      this.delegate = 'CPU';
    }
  }

  private async fallbackToCpu() {
    if (this.delegate !== 'GPU') return;
    this.pose?.close();
    this.pose = null;
    this.delegate = 'CPU';
    this.pose = await this.make(false);
  }

  async detect(video: HTMLVideoElement, now: number): Promise<PoseFrame> {
    try {
      return this.run(video, now);
    } catch (e) {
      if (this.delegate !== 'GPU') throw e;
      await this.fallbackToCpu();
      return this.run(video, now);
    }
  }

  private run(video: HTMLVideoElement, now: number): PoseFrame {
    const result = this.pose!.detectForVideo(video, this.ts(now));
    this.frames++;
    const lm = result.landmarks[0] as Lm[] | undefined, world = result.worldLandmarks[0] as Lm[] | undefined;
    return {
      t: now,
      width: video.videoWidth,
      height: video.videoHeight,
      lm: lm ? lm.map((p) => ({ x: p.x, y: p.y, z: p.z, visibility: p.visibility ?? 0 })) : null,
      world: world ? world.map((p) => ({ x: p.x, y: p.y, z: p.z, visibility: p.visibility ?? 0 })) : null,
    };
  }
}
