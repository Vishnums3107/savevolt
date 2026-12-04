import { Room, SpaceScope } from '../types';

/**
 * Whether a tip or recommendation tagged with `roomId` belongs to `scope` (the shared
 * insightScope). Whole home shows everything; a room shows only what is tagged with it; a floor
 * shows what is tagged with any of its current rooms. Untagged (home-wide) items appear only
 * under Whole home, and so do items whose room has since been deleted.
 */
export const inTipScope = (roomId: string | undefined, scope: SpaceScope, rooms: Room[]): boolean => {
  if (scope.kind === 'home') return true;
  if (!roomId) return false;
  if (scope.kind === 'room') return roomId === scope.roomId;
  return rooms.some((room) => room.id === roomId && room.floorId === scope.floorId);
};

/** Current room of a tag (by id), so a renamed room shows its new name; undefined once deleted. */
export const tipRoom = (roomId: string | undefined, rooms: Room[]): Room | undefined =>
  roomId ? rooms.find((room) => room.id === roomId) : undefined;
