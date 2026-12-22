/**
 * The one player of the app. Its media elements and its bar live outside the tabs, so sound goes on
 * while other tabs are used. Loaded with the first media page, shown once something plays.
 */
import { h, render } from 'preact'
import { tabs } from '../../tabs'
import { loadDoc, updateDoc } from './doc'
import { withoutReferrer } from './net'
import { Queue } from './queue'
import type { Track } from './types'

export type PlayerState = 'idle' | 'loading' | 'playing' | 'paused' | 'error'

const EVENTS = ['play', 'playing', 'pause', 'waiting', 'timeupdate', 'durationchange', 'loadedmetadata', 'ended', 'error', 'volumechange', 'emptied'] as const

class Player {
  readonly queue = new Queue<Track>()
  readonly audio = withoutReferrer(document.createElement('audio'))
  readonly video = withoutReferrer(document.createElement('video'))
  state: PlayerState = 'idle'
  error: string | null = null
  private subs = new Set<() => void>()
  private mounted = false
  private stages: { slot: HTMLElement }[] = []
  private miniSlot: HTMLElement | null = null

  constructor() {
    for (const el of [this.audio, this.video]) {
      el.preload = 'auto'
      for (const ev of EVENTS) el.addEventListener(ev, () => { if (el === this.el) this.onEvent(ev) })
    }
    this.video.playsInline = true
    this.video.className = 'size-full bg-black object-contain'
    this.video.addEventListener('click', () => this.toggle())
    void loadDoc().then((d) => { this.audio.volume = d.volume; this.video.volume = d.volume })
    this.initMediaSession()
  }

  subscribe(fn: () => void): () => void {
    this.subs.add(fn)
    return () => { this.subs.delete(fn) }
  }
  private emit() { this.subs.forEach((f) => f()) }

  get current(): Track | undefined { return this.queue.current }
  get el(): HTMLMediaElement { return this.current?.kind === 'video' ? this.video : this.audio }
  get time(): number { return this.el.currentTime || 0 }
  get duration(): number | undefined {
    const d = this.el.duration
    return Number.isFinite(d) && d > 0 ? d : this.current?.duration
  }
  isCurrent(key: string): boolean { return this.current?.key === key }

  // ---- queue ----
  playAll(tracks: Track[], start?: number): void {
    if (!tracks.length) return
    this.queue.set(tracks, start)
    this.load()
  }
  /** Append; starts playing if nothing was in the queue. Returns the number of new entries. */
  enqueue(tracks: Track[]): number {
    const wasEmpty = !this.current
    const n = this.queue.add(tracks)
    if (wasEmpty && n) this.load()
    else this.emit()
    return n
  }
  next(): void { if (this.queue.next()) this.load() }
  prev(): void {
    // Like every player: back to the start first, then to the previous track.
    if (this.time > 4 || !this.queue.hasPrev) this.seek(0)
    else if (this.queue.prev()) this.load()
  }
  jump(pos: number): void { if (this.queue.jump(pos)) this.load() }
  removeAt(pos: number): void {
    const cur = this.queue.removeAt(pos)
    if (!this.current) this.clear()
    else if (cur) this.load()
    else this.emit()
  }
  setShuffle(on: boolean): void { this.queue.setShuffle(on); this.emit() }
  clear(): void {
    this.queue.clear()
    this.unload(this.audio)
    this.unload(this.video)
    this.state = 'idle'
    this.error = null
    if (document.fullscreenElement) void document.exitFullscreen()
    this.updateSession()
    this.placeVideo()
    this.emit()
  }

  // ---- transport ----
  play(): void {
    if (!this.current) return
    if (this.state === 'error') return this.load()
    void this.el.play().catch((e) => {
      if ((e as Error).name === 'AbortError') return // a newer track was loaded meanwhile
      if ((e as Error).name === 'NotAllowedError') { this.state = 'paused'; this.emit(); return }
      if (this.state !== 'error') this.fail()
    })
  }
  pause(): void { this.el.pause() }
  toggle(): void { if (this.el.paused || this.state === 'error') this.play(); else this.pause() }
  seek(sec: number): void {
    if (!this.current) return
    this.el.currentTime = Math.max(0, Math.min(sec, this.duration ?? sec))
    this.emit()
  }
  setVolume(v: number): void {
    this.audio.volume = this.video.volume = v
    this.setMuted(false)
    updateDoc(() => ({ volume: v }))
  }
  setMuted(m: boolean): void { this.audio.muted = this.video.muted = m; this.emit() }

  private unload(el: HTMLMediaElement) {
    el.pause()
    if (el.hasAttribute('src')) { el.removeAttribute('src'); el.load() }
  }
  private load(): void {
    const t = this.current
    if (!t) return
    this.mount()
    this.unload(this.el === this.audio ? this.video : this.audio)
    this.error = null
    this.state = 'loading'
    this.el.src = t.url
    this.placeVideo()
    this.updateSession()
    this.emit()
    this.play()
  }
  private fail(): void {
    const code = this.el.error?.code
    this.state = 'error'
    this.error = this.current?.url.startsWith('dkmusic:')
      ? 'This file cannot be played. It may have been moved, or the format is not supported.'
      : code === MediaError.MEDIA_ERR_NETWORK ? 'The connection to the Internet Archive broke off.' : 'The Internet Archive did not deliver this file, or its format is not supported.'
    this.emit()
  }
  private onEvent(ev: (typeof EVENTS)[number]): void {
    switch (ev) {
      case 'play': case 'waiting': if (this.state !== 'error') this.state = 'loading'; break
      case 'playing': this.state = 'playing'; this.error = null; break
      case 'timeupdate': if (!this.el.paused && this.state === 'loading' && this.el.readyState >= 3) this.state = 'playing'; break
      case 'pause': if (this.state !== 'error' && this.current) this.state = 'paused'; break
      case 'error': if (this.el.hasAttribute('src')) return this.fail(); break
      case 'ended': if (this.queue.hasNext) return this.next(); this.state = 'paused'; break
    }
    if (ev !== 'timeupdate') this.updatePosition()
    this.emit()
  }

  // ---- where the picture is: on the Movies page while it is visible, else in the bar ----
  addStage(slot: HTMLElement): () => void {
    const s = { slot }
    this.stages.push(s)
    this.placeVideo()
    return () => { this.stages = this.stages.filter((x) => x !== s); this.placeVideo() }
  }
  setMiniSlot(el: HTMLElement | null): void { this.miniSlot = el; this.placeVideo() }
  placeVideo(): void {
    if (this.current?.kind !== 'video') { this.video.remove(); return }
    const visible = this.stages.find((s) => s.slot.isConnected && !(s.slot.closest('.dk-tab-view') as HTMLElement | null)?.hidden)
    const target = visible?.slot ?? this.miniSlot
    if (!target || this.video.parentElement === target) return
    const playing = !this.video.paused
    target.append(this.video)
    // Moving the element can pause it.
    if (playing) queueMicrotask(() => { if (this.video.paused) this.play() })
  }

  private mount(): void {
    if (this.mounted) return
    this.mounted = true
    const root = document.createElement('div')
    root.id = 'dk-player'
    root.className = 'dk-ui flex-none'
    document.getElementById('dk-provider')!.after(root)
    tabs.subscribe(() => this.placeVideo())
    void import('./MiniPlayer').then((m) => render(h(m.MiniPlayer, {}), root))
  }

  // ---- media keys and Now Playing ----
  private initMediaSession(): void {
    const ms = navigator.mediaSession
    if (!ms) return
    const on = (a: MediaSessionAction, fn: MediaSessionActionHandler) => { try { ms.setActionHandler(a, fn) } catch { /* action unknown to this WebKit */ } }
    on('play', () => this.play())
    on('pause', () => this.pause())
    on('nexttrack', () => this.next())
    on('previoustrack', () => this.prev())
    on('seekto', (d) => { if (d.seekTime !== undefined) this.seek(d.seekTime) })
    on('seekforward', (d) => this.seek(this.time + (d.seekOffset ?? 10)))
    on('seekbackward', (d) => this.seek(this.time - (d.seekOffset ?? 10)))
  }
  private updateSession(): void {
    const ms = navigator.mediaSession
    if (!ms) return
    const t = this.current
    // Artwork only from archive.org: the system process loads it and cannot read dkmusic: addresses.
    ms.metadata = t ? new MediaMetadata({ title: t.title, artist: t.artist ?? '', album: t.album ?? '', artwork: t.image?.startsWith('https:') ? [{ src: t.image }] : [] }) : null
    if (!t) ms.playbackState = 'none'
  }
  private updatePosition(): void {
    const ms = navigator.mediaSession
    if (!ms || !this.current) return
    ms.playbackState = this.el.paused ? 'paused' : 'playing'
    const d = this.el.duration
    if (Number.isFinite(d) && d > 0) try { ms.setPositionState?.({ duration: d, position: Math.min(this.time, d), playbackRate: 1 }) } catch { /* ignore */ }
  }
}

export const player = new Player()
;(window as any).dk = Object.assign((window as any).dk ?? {}, { player })

if (import.meta.hot) import.meta.hot.accept(() => location.reload())
