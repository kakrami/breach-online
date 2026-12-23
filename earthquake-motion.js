// Shared, bounded fictional earthquake disturbance for human input and NPC aim.
export function earthquakeAimOffset(at, seed, strength = 1) {
  const time = (Number(at) || 0) * 0.001;
  const phase = ((Number(seed) || 0) % 6283) / 1000;
  const scale = Math.max(0.7, Math.min(1.3, Number(strength) || 1));
  return {
    yaw: scale * (Math.sin(time * 5.1 + phase) * 0.105 + Math.sin(time * 9.6 + phase * 1.7) * 0.038),
    pitch: scale * (Math.cos(time * 4.4 + phase * 1.3) * 0.058 + Math.sin(time * 8.2 + phase * 0.7) * 0.023),
  };
}
