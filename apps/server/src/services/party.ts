/**
 * Watch together: rooms where everyone's player follows the same play, pause and seek.
 *
 * A room lives in memory (it's for one sitting; a restart ends it) and has a short code to
 * share. Each member plays their own stream of the title, at the quality that suits their
 * connection, so the server only keeps the shared clock: playing or paused, and where. Anyone
 * can play, pause or seek; every change goes to every member over the event stream with the
 * server's clock, and each player lines itself up (see the web's lib/party.ts).
 *
 * Members report where they are every few seconds and when their player is loading. With
 * "wait for everyone" on, a member who's loading pauses the room until they've caught up.
 * Someone who stops reporting for a minute is dropped; an empty room closes.
 */
import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { PartyState } from '@opex/shared';
import type { Ctx } from '../context';
import type { AuthUser } from '../auth/auth';
import { HttpError } from '../auth/auth';
import { items, users } from '../db/schema';
import { viewerOf } from '../access/viewer';

/** No 0/O, 1/I/L: easy to read out. */
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const STALE_MS = 60_000;

interface Member {
  userId: number;
  name: string;
  positionS: number;
  buffering: boolean;
  seenAt: number;
}

interface Room {
  code: string;
  itemId: number;
  title: string;
  hostId: number;
  playing: boolean;
  positionS: number;
  at: number;
  rev: number;
  waitForAll: boolean;
  /** Paused by the server for someone loading (resumes by itself), not by a person. */
  autoPaused: boolean;
  members: Map<number, Member>;
}

export function newCode(): string {
  const bytes = crypto.randomBytes(6);
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('');
}

export class PartyService {
  private rooms = new Map<string, Room>();
  private timer: NodeJS.Timeout;

  constructor(
    private readonly ctx: Ctx,
    private readonly clock: () => number = Date.now,
  ) {
    this.timer = setInterval(() => this.sweep(), 15_000);
    this.timer.unref?.();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  create(user: AuthUser, itemId: number): PartyState {
    const item = this.ctx.db.select().from(items).where(eq(items.id, itemId)).get();
    if (!item || !viewerOf(this.ctx, user.id).canSee({ item: item.id })) throw new HttpError(404, 'not_found', 'Item not found');
    if (item.kind !== 'movie' && item.kind !== 'episode') throw new HttpError(400, 'not_playable', 'Pick a film or an episode');
    this.leaveAll(user.id);
    let code = newCode();
    while (this.rooms.has(code)) code = newCode();
    const show = item.kind === 'episode' && item.showId ? this.ctx.db.select({ title: items.title }).from(items).where(eq(items.id, item.showId)).get() : undefined;
    const title = show ? `${show.title} · ${item.title}` : item.title;
    const room: Room = { code, itemId, title, hostId: user.id, playing: false, positionS: 0, at: this.clock(), rev: 1, waitForAll: true, autoPaused: false, members: new Map() };
    room.members.set(user.id, this.member(user));
    this.rooms.set(code, room);
    this.ctx.log.info({ code, itemId, user: user.id }, 'watch together room opened');
    return this.view(room);
  }

  get(user: AuthUser, code: string): PartyState {
    return this.view(this.room(user, code));
  }

  join(user: AuthUser, code: string): PartyState {
    const room = this.room(user, code);
    if (!room.members.has(user.id)) {
      this.leaveAll(user.id, code);
      room.members.set(user.id, this.member(user));
    } else room.members.get(user.id)!.seenAt = this.clock();
    this.push(room);
    return this.view(room);
  }

  leave(userId: number, code: string): void {
    const room = this.rooms.get(code.toUpperCase());
    if (!room || !room.members.delete(userId)) return;
    if (!room.members.size) return this.close(room);
    if (room.hostId === userId) room.hostId = room.members.keys().next().value!;
    this.settle(room);
    this.push(room);
  }

  control(user: AuthUser, code: string, action: 'play' | 'pause' | 'seek', positionS: number): PartyState {
    const room = this.member$(user, code);
    room.positionS = positionS;
    room.at = this.clock();
    if (action === 'play') room.playing = true;
    if (action === 'pause') room.playing = false;
    room.autoPaused = false;
    room.rev++;
    // After a seek everyone reloads: anyone still loading holds the room as usual.
    this.push(room);
    return this.view(room);
  }

  report(user: AuthUser, code: string, positionS: number, buffering: boolean): PartyState {
    const room = this.member$(user, code);
    const m = room.members.get(user.id)!;
    m.positionS = positionS;
    m.buffering = buffering;
    m.seenAt = this.clock();
    if (this.settle(room)) this.push(room);
    return this.view(room);
  }

  settings(user: AuthUser, code: string, waitForAll: boolean): PartyState {
    const room = this.member$(user, code);
    if (room.hostId !== user.id) throw new HttpError(403, 'not_host', 'Only the person who started the room can change this');
    room.waitForAll = waitForAll;
    this.settle(room);
    this.push(room);
    return this.view(room);
  }

  /** Pause for (or resume after) members who are loading. True when the room changed. */
  private settle(room: Room): boolean {
    const loading = [...room.members.values()].some((m) => m.buffering);
    const now = this.clock();
    if (room.waitForAll && loading && room.playing) {
      room.positionS = this.position(room, now);
      room.at = now;
      room.playing = false;
      room.autoPaused = true;
      room.rev++;
      return true;
    }
    if (room.autoPaused && (!loading || !room.waitForAll)) {
      room.at = now;
      room.playing = true;
      room.autoPaused = false;
      room.rev++;
      return true;
    }
    return false;
  }

  private position(room: Room, now = this.clock()): number {
    return room.playing ? room.positionS + (now - room.at) / 1000 : room.positionS;
  }

  private sweep(): void {
    const now = this.clock();
    for (const room of [...this.rooms.values()]) {
      for (const m of [...room.members.values()]) if (now - m.seenAt > STALE_MS) this.leave(m.userId, room.code);
    }
  }

  private leaveAll(userId: number, except?: string): void {
    for (const room of [...this.rooms.values()]) if (room.code !== except && room.members.has(userId)) this.leave(userId, room.code);
  }

  private close(room: Room): void {
    this.rooms.delete(room.code);
    this.ctx.log.info({ code: room.code }, 'watch together room closed');
  }

  private room(user: AuthUser, code: string): Room {
    const room = this.rooms.get(code.toUpperCase());
    if (!room) throw new HttpError(404, 'party_not_found', 'That room has closed, or the code is wrong');
    const item = this.ctx.db.select({ libraryId: items.libraryId }).from(items).where(eq(items.id, room.itemId)).get();
    if (!item || !viewerOf(this.ctx, user.id).canSee({ item: room.itemId })) throw new HttpError(404, 'party_not_found', 'That room has closed, or the code is wrong');
    return room;
  }

  private member$(user: AuthUser, code: string): Room {
    const room = this.room(user, code);
    if (!room.members.has(user.id)) throw new HttpError(403, 'not_in_party', 'Join the room first');
    return room;
  }

  private member(user: AuthUser): Member {
    const row = this.ctx.db.select({ displayName: users.displayName }).from(users).where(eq(users.id, user.id)).get();
    return { userId: user.id, name: row?.displayName || user.username, positionS: 0, buffering: false, seenAt: this.clock() };
  }

  private view(room: Room): PartyState {
    const now = this.clock();
    return {
      code: room.code,
      itemId: room.itemId,
      title: room.title,
      hostId: room.hostId,
      playing: room.playing,
      positionS: room.positionS,
      at: room.at,
      rev: room.rev,
      waitForAll: room.waitForAll,
      waitingFor: room.autoPaused ? [...room.members.values()].filter((m) => m.buffering).map((m) => m.name) : [],
      members: [...room.members.values()].map((m) => ({ userId: m.userId, name: m.name, isHost: m.userId === room.hostId, positionS: m.positionS, buffering: m.buffering })),
      now,
    };
  }

  private push(room: Room): void {
    const state = this.view(room);
    for (const id of room.members.keys()) this.ctx.events.publish(id, { type: 'party', code: room.code, state });
  }
}
