import { describe, expect, it } from 'vitest';
import { ORB_FRAGMENT, ORB_UNIFORMS, orbBegin, orbStep, type OrbInput } from './huddle-orb.js';
import { ORB_TINTS } from './huddle-orb-tint.js';

const input = (over: Partial<OrbInput> = {}): OrbInput => ({ mode: 'listening', muted: false, level: 0, tint: ORB_TINTS[0]!, light: false, still: false, ...over });
const run = (frames: number, over: Partial<OrbInput> = {}) => {
    const state = orbBegin();
    let frame = orbStep(state, 0, input(over));
    for (let i = 1; i < frames; i++) frame = orbStep(state, i * 16, input(over));
    return frame;
};

describe('the huddle orb', () => {
    it('declares every uniform the frame sets', () => {
        for (const name of ORB_UNIFORMS) expect(ORB_FRAGMENT).toContain(name);
    });

    it('eases toward who is talking', () => {
        const speaking = run(120, { mode: 'speaking', level: 0.8 });
        expect(speaking.uSpeak).toBeGreaterThan(0.95);
        expect(speaking.uLevel).toBeGreaterThan(0.75);
        expect(speaking.uHear).toBeLessThan(0.01);
        const listening = run(120, { mode: 'listening', level: 0.5 });
        expect(listening.uHear).toBeGreaterThan(0.95);
        expect(run(120, { mode: 'listening', muted: true }).uHear).toBeLessThan(0.01);
    });

    it('breathes while connecting, and only then without a voice', () => {
        const levels = Array.from({ length: 6 }, (_, i) => run(30 + i * 20, { mode: 'connecting' }).uLevel);
        expect(Math.max(...levels) - Math.min(...levels)).toBeGreaterThan(0.1);
        expect(run(120, { mode: 'idle', level: 1 }).uLevel).toBe(0);
    });

    it('holds still under reduced motion, and takes the colour down on a light ground', () => {
        const still = run(120, { mode: 'speaking', level: 1, still: true });
        expect(still.uT).toBe(0);
        expect(still.uSpin).toBe(0);
        expect(still.uLevel).toBe(0);
        const light = run(2, { light: true });
        expect(light.uLight).toBe(1);
        expect(light.uTint[0]).toBeCloseTo(ORB_TINTS[0]!.silk[0] * 0.84);
    });
});
