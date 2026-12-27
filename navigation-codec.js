// Compact layered navigation storage. The v2 format preserves exact float32
// elevations and directed neighbor order while encoding small integer deltas.
export function decodeNavigationInts(value, signed = false) {
  const bytes = atob(value);
  let n = 0, shift = 0, out = [];
  for (let i=0;i<bytes.length;i++) {
    const b=bytes.charCodeAt(i);
    n |= (b & 127) << shift;
    if (b & 128) { shift += 7; if (shift > 28) throw Error('Invalid navigation integer'); }
    else { out.push(signed ? (n >>> 1) ^ -(n & 1) : n >>> 0); n = shift = 0; }
  }
  if (shift) throw Error('Truncated navigation integer');
  return out;
}
export function decodeNavigationCounts(value) {
  const counts=decodeNavigationInts(value), out=new Uint32Array(counts.length+1);
  for(let i=0;i<counts.length;i++) out[i+1]=out[i]+counts[i];
  return out;
}
export function decodeNavigationNeighbors(value, edgeOffsets) {
  const packed=decodeNavigationInts(value,true), out=new Uint32Array(packed.length);
  if(packed.length!==edgeOffsets.at(-1)) throw Error('Invalid neighbor count');
  for(let i=0;i+1<edgeOffsets.length;i++) for(let j=edgeOffsets[i];j<edgeOffsets[i+1];j++) out[j]=i+packed[j];
  return out;
}
