// Abstract sci-fi equipment rules. These are game balance values, not physical specifications.
export const TACTICAL_PULSES = Object.freeze({
  repair: Object.freeze({ name: 'REPAIR PULSE', short: 'REPAIR', radius: 6, color: 0x57dfa0, description: 'Restore up to 30 health to nearby allies and yourself.' }),
  cleanse: Object.freeze({ name: 'CLEANSE PULSE', short: 'CLEANSE', radius: 8, color: 0x76d8fa, description: 'Clear flash effects and equipment disruption from nearby allies and yourself.' }),
  supply: Object.freeze({ name: 'SUPPLY PULSE', short: 'SUPPLY', radius: 6, color: 0xe4c768, description: 'Refill half a magazine of your current weapon and nearby allies’ current weapons.' }),
  disrupt: Object.freeze({ name: 'DISRUPT PULSE', short: 'DISRUPT', radius: 7, color: 0xb084ef, description: 'Block nearby enemies from using equipment for 5 seconds.' }),
});
export const PULSE_REPAIR_HP = 30;
export const PULSE_DISRUPT_MS = 5000;
