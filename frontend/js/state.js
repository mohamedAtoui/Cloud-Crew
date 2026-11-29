// Session state and mission progression, shared across scenes and panels.

import { MISSIONS } from './missions.js';

const ADJECTIVES = ['sus', 'brave', 'sleepy', 'chaotic', 'polite', 'feral', 'caffeinated', 'lost'];
const COLOURS = ['lime', 'cyan', 'amber', 'violet', 'rose', 'teal'];

export const CREW = [
  { id: 'crew_blue', label: 'blue' },
  { id: 'crew_red', label: 'red' },
  { id: 'crew_lime', label: 'lime' },
  { id: 'crew_orange', label: 'orange' },
];

export function randomName() {
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  return `${pick(ADJECTIVES)}-${pick(COLOURS)}-${Math.floor(Math.random() * 90 + 10)}`;
}

export const state = {
  player: randomName(),
  crew: CREW[0].id,
  sessionId: '',
  score: 0,
  config: null,
  room: 'lobby',
  missionIndex: 0,
  // Keyed "<missionId>:<task>" rather than by room, because one deck hosts different
  // tasks in different missions and each has to be tracked on its own.
  done: new Set(),
};

export const taskKey = (missionId, task) => `${missionId}:${task}`;

export function addScore(n) {
  state.score += n;
  window.dispatchEvent(new CustomEvent('cc:score', { detail: state.score }));
}

export const currentMission = () => MISSIONS[state.missionIndex];

export const isTaskDone = (missionId, task) => state.done.has(taskKey(missionId, task));

/** Marks one objective complete. Panels call this instead of tracking rooms. */
export function completeTask(missionId, task) {
  state.done.add(taskKey(missionId, task));
  window.dispatchEvent(new CustomEvent('cc:completed', { detail: { missionId, task } }));
}

export function missionProgress(mission = currentMission()) {
  const done = mission.objectives.filter((o) => isTaskDone(mission.id, o.task)).length;
  return { mission, done, total: mission.objectives.length };
}

export const missionComplete = (mission = currentMission()) => {
  const { done, total } = missionProgress(mission);
  return done >= total;
};

/** A mission opens once every objective of the one before it is done. */
export function isMissionUnlocked(index) {
  if (index === 0) return true;
  return missionComplete(MISSIONS[index - 1]);
}

export const hasNextMission = () => state.missionIndex < MISSIONS.length - 1;

/** Advance to the next mission. Returns false when the campaign is over. */
export function advanceMission() {
  if (!hasNextMission()) return false;
  state.missionIndex += 1;
  window.dispatchEvent(new Event('cc:mission'));
  return true;
}

/**
 * The objective the active mission wants done in this room, if any.
 *
 * A deck can hold more than one objective in the same mission, so prefer the first
 * one still outstanding; once they are all done, keep showing the last so walking
 * back in reads as finished rather than as empty.
 */
export function objectiveForRoom(roomId) {
  const mission = currentMission();
  const here = mission.objectives.filter((o) => o.room === roomId);
  if (!here.length) return null;
  const objective = here.find((o) => !isTaskDone(mission.id, o.task)) ?? here[here.length - 1];
  return { mission, objective };
}
