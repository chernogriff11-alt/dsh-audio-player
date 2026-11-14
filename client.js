/**
 * Audio player for the right Sidebar.
 *
 * Registers an `audio` document renderer: a file with an audio suffix opens in
 * the document tab with a player instead of the plain-text fallback. The bytes
 * arrive through the preview's own complete-file read, so this module never
 * touches the Host filesystem; the playlist lists the opened file's directory
 * through the workspace Remote and reads a chosen track the same way.
 *
 * Everything is browser-side: the Host half of the bundle is empty.
 */

window.__ModuleLoader__.load({
  id: 'dsh-audio-player',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    /** Renderer identity, shared by the metadata registration and the keyed body. */
    const BODY_ID = 'dsh-audio-player/audio';
    /** Copy namespace. */
    const NS = 'sidebarAudio';

    /** Suffixes this renderer claims. */
    const AUDIO_EXTENSIONS = ['mp3', 'wav', 'ogg', 'oga', 'flac', 'm4a', 'aac', 'opus', 'weba'];

    /** Media type per suffix; the browser picks its decoder from this. */
    const MEDIA_TYPES = {
      mp3: 'audio/mpeg',
      wav: 'audio/wav',
      ogg: 'audio/ogg',
      oga: 'audio/ogg',
      flac: 'audio/flac',
      m4a: 'audio/mp4',
      aac: 'audio/aac',
      opus: 'audio/ogg',
      weba: 'audio/webm',
    };

    /** Volume survives a reload; the key is namespaced to this plugin. */
    const VOLUME_KEY = 'dsh-audio-player.volume';

    /** Durations learned once per path, so the playlist can show them without re-reading. */
    const durationCache = new Map();

    // ── helpers ──────────────────────────────────────────────────────────────

    /**
     * Read the session and path out of a `dsh-resource://file/session/…` address.
     * @param address - the tab's resource address.
     * @returns the decoded parts, or null for any other address shape.
     */
    function parseFileAddress(address) {
      const prefix = 'dsh-resource://file/';
      if (typeof address !== 'string' || !address.startsWith(prefix)) return null;
      const end = address.search(/[?#]/);
      const body = address.slice(prefix.length, end === -1 ? undefined : end);
      const parts = body.split('/');
      if (parts[0] !== 'session') return null;
      const id = parts[1];
      const segments = parts.slice(2);
      if (!id || segments.length === 0) return null;
      try {
        return { sessionId: decodeURIComponent(id), path: segments.map(decodeURIComponent).join('/') };
      } catch {
        return null;
      }
    }

    /** Directory part of a `/`-separated path; empty for a bare name. */
    function dirnameOf(path) {
      const index = path.lastIndexOf('/');
      return index === -1 ? '' : path.slice(0, index);
    }

    /** Last segment of a `/`-separated path. */
    function basenameOf(path) {
      const index = path.lastIndexOf('/');
      return index === -1 ? path : path.slice(index + 1);
    }

    /** Lower-case suffix without the dot; empty when the name has none. */
    function extensionOf(name) {
      const index = name.lastIndexOf('.');
      return index === -1 ? '' : name.slice(index + 1).toLowerCase();
    }

    /** Join a directory and a child name with `/`. */
    function joinPath(dir, name) {
      return dir ? `${dir}/${name}` : name;
    }

    /** Whether a file name carries a suffix this renderer plays. */
    function isAudioName(name) {
      return AUDIO_EXTENSIONS.includes(extensionOf(name));
    }

    /** Media type for a path, defaulting to mp3 so an odd suffix still plays. */
    function mediaTypeOf(path) {
      return MEDIA_TYPES[extensionOf(basenameOf(path))] || 'audio/mpeg';
    }

    /** `m:ss`, or `h:mm:ss` past an hour. */
    function formatTime(seconds) {
      if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
      const total = Math.floor(seconds);
      const s = total % 60;
      const m = Math.floor(total / 60) % 60;
      const hours = Math.floor(total / 3600);
      const pad = (value) => String(value).padStart(2, '0');
      return hours > 0 ? `${hours}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
    }

    /** Human byte size in the user's locale. */
    function formatSize(bytes) {
      if (!Number.isFinite(bytes) || bytes <= 0) return '';
      if (bytes < 1024) return `${bytes} Б`;
      if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`;
      return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} МБ`;
    }

    /** Stored volume, clamped to the media element's range. */
    function loadVolume() {
      try {
        const raw = window.localStorage.getItem(VOLUME_KEY);
        const value = raw === null ? 1 : Number(raw);
        return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 1;
      } catch {
        return 1;
      }
    }

    /** Persist the volume; a blocked storage must not break playback. */
    function saveVolume(value) {
      try {
        window.localStorage.setItem(VOLUME_KEY, String(value));
      } catch {
        /* ignore */
      }
    }

    // ── icons ────────────────────────────────────────────────────────────────

    /** One filled 24×24 glyph. */
    function Icon({ d, size }) {
      return h(
        'svg',
        {
          viewBox: '0 0 24 24',
          width: size || 20,
          height: size || 20,
          'aria-hidden': true,
          focusable: false,
          style: { display: 'block' },
        },
        h('path', { d, fill: 'currentColor' }),
      );
    }

    const ICON_PLAY = 'M8 5v14l11-7z';
    const ICON_PAUSE = 'M6 5h4v14H6zm8 0h4v14h-4z';
    const ICON_PREV = 'M6 6h2v12H6zm3.5 6L18 18V6z';
    const ICON_NEXT = 'M16 6h2v12h-2zM6 18l8.5-6L6 6z';
    const ICON_SPEAKER = 'M3 9v6h4l5 5V4L7 9H3zm12.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4z';
    const ICON_MUTED = 'M3 9v6h4l5 5V4L7 9H3zm14.7 3 2.3-2.3-1.4-1.4L16.3 10.6 14 8.3l-1.4 1.4 2.3 2.3-2.3 2.3 1.4 1.4 2.3-2.3 2.3 2.3 1.4-1.4z';

    /** Three bars that pulse while a track plays. */
    function Equalizer() {
      return h('span', { className: 'dap-eq', 'aria-hidden': true }, h('i'), h('i'), h('i'));
    }

    // ── styles ───────────────────────────────────────────────────────────────

    const CSS = `
.dap-root{--dap-accent:var(--dsw-alias-brand-primary-new-colorprimary-new-color,var(--dsw-alias-state-business-primary));
display:flex;flex-direction:column;gap:14px;box-sizing:border-box;width:100%;min-height:100%;padding:16px;
font-family:var(--dsw-font-family,sans-serif);color:var(--dsw-alias-label-primary);outline:none}
.dap-card{display:flex;flex-direction:column;gap:14px;min-width:0}
.dap-head{display:flex;flex-direction:column;gap:3px;min-width:0}
.dap-title{font-size:15px;font-weight:600;line-height:1.3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dap-meta{font-size:12px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.dap-progress{position:relative;display:flex;align-items:center;height:20px;cursor:pointer;touch-action:none;border-radius:4px}
.dap-progress:focus-visible{outline:2px solid var(--dap-accent);outline-offset:2px}
.dap-track{position:relative;width:100%;height:4px;border-radius:999px;background:var(--dsw-alias-border-l2)}
.dap-fill{position:absolute;left:0;top:0;bottom:0;border-radius:999px;background:var(--dap-accent)}
.dap-thumb{position:absolute;top:50%;width:12px;height:12px;margin-left:-6px;border-radius:50%;
background:var(--dap-accent);transform:translateY(-50%)}
.dap-times{display:flex;justify-content:space-between;margin-top:2px;font-size:11px;
color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.dap-transport{display:flex;align-items:center;justify-content:center;gap:16px;flex-wrap:wrap}
.dap-btn{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;padding:0;
border:0;border-radius:50%;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
.dap-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dap-btn:disabled{opacity:.35;cursor:default}
.dap-play{display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;padding:0;
border:0;border-radius:50%;background:var(--dap-accent);color:var(--dsw-alias-label-on-color);cursor:pointer}
.dap-play:hover{filter:brightness(1.08)}
.dap-volume{display:flex;align-items:center;gap:6px}
.dap-range{width:84px;accent-color:var(--dap-accent);cursor:pointer}
.dap-list{display:flex;flex-direction:column;gap:2px;min-width:0}
.dap-list-head{padding:0 2px 6px;font-size:11px;letter-spacing:.06em;text-transform:uppercase;
color:var(--dsw-alias-label-caption)}
.dap-rows{display:flex;flex-direction:column;gap:2px}
.dap-row{display:flex;align-items:center;gap:10px;width:100%;padding:8px 10px;border:0;
border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-primary);
font:inherit;font-size:13px;text-align:left;cursor:pointer}
.dap-row:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dap-row.is-active{background:color-mix(in srgb,var(--dap-accent) 12%,transparent);
box-shadow:inset 2px 0 0 var(--dap-accent)}
.dap-row-icon{display:inline-flex;flex:none;width:16px;justify-content:center;color:var(--dsw-alias-label-tertiary)}
.dap-row.is-active .dap-row-icon{color:var(--dap-accent)}
.dap-row-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dap-row-time{flex:none;font-size:11px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.dap-empty{padding:10px 2px;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.dap-status{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;
min-height:180px;text-align:center;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.5}
.dap-status p{margin:0}
.dap-retry{padding:6px 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;
background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer}
.dap-retry:hover{background:var(--dsw-alias-interactive-bg-hover)}
.dap-skeleton{display:flex;flex-direction:column;gap:10px;padding-top:4px}
.dap-skel{height:14px;border-radius:6px;background:var(--dsw-alias-bg-skeleton)}
.dap-skel.is-title{width:62%;height:18px}
.dap-skel.is-meta{width:38%}
.dap-skel.is-bar{width:100%;height:4px;margin-top:8px}
.dap-eq{display:inline-flex;align-items:flex-end;gap:2px;height:12px}
.dap-eq i{display:block;width:2px;border-radius:1px;background:currentColor;animation:dap-eq 900ms ease-in-out infinite}
.dap-eq i:nth-child(1){height:5px;animation-delay:0ms}
.dap-eq i:nth-child(2){height:11px;animation-delay:150ms}
.dap-eq i:nth-child(3){height:7px;animation-delay:300ms}
@keyframes dap-eq{0%,100%{transform:scaleY(.5)}50%{transform:scaleY(1)}}
@media (prefers-reduced-motion:reduce){.dap-eq i{animation:none}}
`;

    // ── copy ─────────────────────────────────────────────────────────────────

    const RU = {
      title: 'Аудио',
      loading: 'Загружаю трек…',
      failed: 'Не удалось прочитать файл',
      retry: 'Повторить',
      unsupported: 'Этот файл не аудио',
      playlistTitle: 'В этой папке',
      emptyPlaylist: 'В папке больше нет аудиофайлов',
      loadingList: 'Смотрю папку…',
      play: 'Играть',
      pause: 'Пауза',
      prev: 'Предыдущий',
      next: 'Следующий',
      volume: 'Громкость',
      seek: 'Позиция',
    };

    const EN = {
      title: 'Audio',
      loading: 'Loading track…',
      failed: 'Could not read the file',
      retry: 'Retry',
      unsupported: 'This file is not audio',
      playlistTitle: 'In this folder',
      emptyPlaylist: 'No other audio files in this folder',
      loadingList: 'Reading the folder…',
      play: 'Play',
      pause: 'Pause',
      prev: 'Previous',
      next: 'Next',
      volume: 'Volume',
      seek: 'Position',
    };

    // ── body ─────────────────────────────────────────────────────────────────

    /**
     * Player body: the opened track, its transport, and the folder playlist.
     * @param props - document body props plus the injected workspace readers.
     * @returns the player, a loading skeleton, or a failure with Retry.
     */
    function AudioBody(props) {
      const { content, resourceAddress } = props;
      // Both are supplied by the document slot; the fallbacks keep a missing
      // hook or dictionary from blanking the whole pane.
      const t = typeof props.t === 'function' ? props.t : (key) => key;
      const tabInfo = typeof props.useTabInfo === 'function' ? props.useTabInfo() : null;
      const tab = (tabInfo && tabInfo.tab) || { id: 'dsh-audio-player', signal: undefined };
      const file = React.useMemo(() => parseFileAddress(resourceAddress), [resourceAddress]);
      const openedPath = file ? file.path : '';
      const openedData = content && content.kind === 'bytes' ? content.data : undefined;

      const [track, setTrack] = React.useState(null);
      const [url, setUrl] = React.useState(null);
      const [status, setStatus] = React.useState('loading');
      const [errorText, setErrorText] = React.useState('');
      const [playing, setPlaying] = React.useState(false);
      const [current, setCurrent] = React.useState(0);
      const [duration, setDuration] = React.useState(0);
      const [volume, setVolume] = React.useState(loadVolume);
      const [playlist, setPlaylist] = React.useState([]);
      const [listState, setListState] = React.useState('idle');

      const audioRef = React.useRef(null);
      const draggingRef = React.useRef(false);
      const pendingPlayRef = React.useRef(false);
      const volumeRef = React.useRef(volume);
      volumeRef.current = volume;

      // The injected face is created once per registration; keep it in a ref so
      // the effects below never re-run because of a new object identity.
      const faceRef = React.useRef({ listAudio: props.listAudio, readAudio: props.readAudio });
      faceRef.current = { listAudio: props.listAudio, readAudio: props.readAudio };

      // The opened file is the first track; a new file in the same tab replaces it.
      React.useEffect(() => {
        if (!openedPath) {
          setStatus('error');
          setErrorText(t('unsupported'));
          return;
        }
        if (openedData === undefined) {
          setStatus('error');
          setErrorText(t('failed'));
          return;
        }
        setTrack({ path: openedPath, data: openedData });
        setStatus('ready');
        setErrorText('');
      }, [openedPath, openedData, t]);

      // One Blob URL per track; the previous one is revoked by its own cleanup.
      React.useEffect(() => {
        if (!track || !track.data) return undefined;
        const blob = new Blob([track.data], { type: mediaTypeOf(track.path) });
        const next = URL.createObjectURL(blob);
        setUrl(next);
        return () => URL.revokeObjectURL(next);
      }, [track]);

      // A new source starts at zero; a queued play (playlist switch) fires here.
      React.useEffect(() => {
        if (!url) return;
        const element = audioRef.current;
        if (!element) return;
        element.volume = volumeRef.current;
        setCurrent(0);
        setDuration(0);
        if (pendingPlayRef.current) {
          pendingPlayRef.current = false;
          const started = element.play();
          if (started && typeof started.catch === 'function') started.catch(() => {});
        }
      }, [url]);

      React.useEffect(() => {
        const element = audioRef.current;
        if (element) element.volume = volume;
        saveVolume(volume);
      }, [volume]);

      // The playlist is the opened file's directory, filtered to audio.
      React.useEffect(() => {
        if (!file || typeof faceRef.current.listAudio !== 'function') return undefined;
        const dir = dirnameOf(file.path);
        let cancelled = false;
        setListState('loading');
        Promise.resolve(faceRef.current.listAudio(dir, tab.signal))
          .then((result) => {
            if (cancelled) return;
            if (!result || !result.ok) {
              setListState('error');
              return;
            }
            const entries = (result.value && result.value.entries) || [];
            const items = entries
              .filter((entry) => entry.type === 'file' && isAudioName(entry.name))
              .map((entry) => ({ name: entry.name, path: joinPath(dir, entry.name), size: entry.size }))
              .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
            setPlaylist(items);
            setListState('ready');
          })
          .catch(() => {
            if (!cancelled) setListState('error');
          });
        return () => {
          cancelled = true;
        };
      }, [file, tab.signal]);

      const currentIndex = React.useMemo(
        () => playlist.findIndex((item) => track && item.path === track.path),
        [playlist, track],
      );

      /** Load one track and start it; the opened file needs no read. */
      const playPath = React.useCallback(
        (path) => {
          if (!path) return;
          if (track && track.path === path) {
            const element = audioRef.current;
            if (!element) return;
            if (element.paused) {
              const started = element.play();
              if (started && typeof started.catch === 'function') started.catch(() => {});
            } else {
              element.pause();
            }
            return;
          }
          if (path === openedPath && openedData !== undefined) {
            pendingPlayRef.current = true;
            setTrack({ path, data: openedData });
            setStatus('ready');
            return;
          }
          if (typeof faceRef.current.readAudio !== 'function') return;
          setStatus('loading');
          setErrorText('');
          pendingPlayRef.current = true;
          Promise.resolve(faceRef.current.readAudio(path, tab.signal))
            .then((result) => {
              if (!result || !result.ok) {
                pendingPlayRef.current = false;
                setStatus('error');
                setErrorText(t('failed'));
                return;
              }
              setTrack({ path, data: result.value.data });
              setStatus('ready');
            })
            .catch(() => {
              pendingPlayRef.current = false;
              setStatus('error');
              setErrorText(t('failed'));
            });
        },
        [track, openedPath, openedData, tab.signal, t],
      );

      const togglePlay = React.useCallback(() => {
        const element = audioRef.current;
        if (!element) return;
        if (element.paused) {
          const started = element.play();
          if (started && typeof started.catch === 'function') started.catch(() => {});
        } else {
          element.pause();
        }
      }, []);

      const step = React.useCallback((delta) => {
        const element = audioRef.current;
        if (!element || !Number.isFinite(element.duration)) return;
        element.currentTime = Math.min(element.duration, Math.max(0, element.currentTime + delta));
      }, []);

      const goPrev = React.useCallback(() => {
        if (currentIndex > 0) playPath(playlist[currentIndex - 1].path);
      }, [currentIndex, playlist, playPath]);

      const goNext = React.useCallback(() => {
        if (currentIndex >= 0 && currentIndex + 1 < playlist.length) playPath(playlist[currentIndex + 1].path);
      }, [currentIndex, playlist, playPath]);

      const onEnded = React.useCallback(() => {
        setPlaying(false);
        if (currentIndex >= 0 && currentIndex + 1 < playlist.length) {
          playPath(playlist[currentIndex + 1].path);
          return;
        }
        const element = audioRef.current;
        if (element) element.currentTime = 0;
        setCurrent(0);
      }, [currentIndex, playlist, playPath]);

      const seekFromClientX = React.useCallback((clientX, element) => {
        const audio = audioRef.current;
        if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
        const rect = element.getBoundingClientRect();
        if (rect.width <= 0) return;
        const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
        audio.currentTime = ratio * audio.duration;
        setCurrent(audio.currentTime);
      }, []);

      const onPointerDown = React.useCallback((event) => {
        if (event.button !== undefined && event.button !== 0) return;
        draggingRef.current = true;
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          /* ignore */
        }
        seekFromClientX(event.clientX, event.currentTarget);
      }, [seekFromClientX]);

      const onPointerMove = React.useCallback((event) => {
        if (!draggingRef.current) return;
        seekFromClientX(event.clientX, event.currentTarget);
      }, [seekFromClientX]);

      const onPointerUp = React.useCallback((event) => {
        draggingRef.current = false;
        try {
          event.currentTarget.releasePointerCapture(event.pointerId);
        } catch {
          /* ignore */
        }
      }, []);

      const onSeekKey = React.useCallback((event) => {
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          step(-5);
        } else if (event.key === 'ArrowRight') {
          event.preventDefault();
          step(5);
        } else if (event.key === 'Home') {
          event.preventDefault();
          step(-Infinity);
        } else if (event.key === 'End') {
          event.preventDefault();
          step(Infinity);
        }
      }, [step]);

      const onRootKey = React.useCallback((event) => {
        const target = event.target;
        if (target && typeof target.closest === 'function'
          && target.closest('input,textarea,button,[contenteditable="true"]')) return;
        if (event.key === ' ' || event.key === 'Spacebar') {
          event.preventDefault();
          togglePlay();
        } else if (event.key === 'ArrowLeft') {
          event.preventDefault();
          step(-5);
        } else if (event.key === 'ArrowRight') {
          event.preventDefault();
          step(5);
        }
      }, [togglePlay, step]);

      const onLoadedMetadata = React.useCallback((event) => {
        const element = event.currentTarget;
        const value = element.duration;
        if (Number.isFinite(value) && value > 0) {
          setDuration(value);
          if (track) durationCache.set(track.path, value);
        }
      }, [track]);

      const onTimeUpdate = React.useCallback((event) => {
        setCurrent(event.currentTarget.currentTime);
      }, []);

      const onAudioError = React.useCallback(() => {
        setStatus('error');
        setErrorText(t('failed'));
      }, [t]);

      const retry = React.useCallback(() => {
        if (!openedPath || openedData === undefined) return;
        setStatus('ready');
        setErrorText('');
        setTrack({ path: openedPath, data: openedData });
      }, [openedPath, openedData]);

      const name = track ? basenameOf(track.path) : basenameOf(openedPath);
      const size = track && track.data ? track.data.byteLength : undefined;
      const metaParts = [extensionOf(name).toUpperCase() || 'AUDIO'];
      if (duration > 0) metaParts.push(formatTime(duration));
      const sizeText = formatSize(size);
      if (sizeText) metaParts.push(sizeText);

      const ratio = duration > 0 ? Math.min(1, Math.max(0, current / duration)) : 0;
      const hasPrev = currentIndex > 0;
      const hasNext = currentIndex >= 0 && currentIndex + 1 < playlist.length;

      const audio = h('audio', {
        ref: audioRef,
        src: url || undefined,
        preload: 'metadata',
        style: { display: 'none' },
        onTimeUpdate,
        onLoadedMetadata,
        onDurationChange: onLoadedMetadata,
        onEnded,
        onPlay: () => setPlaying(true),
        onPause: () => setPlaying(false),
        onError: onAudioError,
      });

      if (status === 'loading') {
        return h('div', { className: 'dap-root', 'data-dap-root': 'loading' },
          h('style', null, CSS),
          audio,
          h('div', { className: 'dap-skeleton' },
            h('div', { className: 'dap-skel is-title' }),
            h('div', { className: 'dap-skel is-meta' }),
            h('div', { className: 'dap-skel is-bar' }),
          ),
          h('div', { className: 'dap-empty' }, t('loading')),
        );
      }

      if (status === 'error') {
        return h('div', { className: 'dap-root', 'data-dap-root': 'error' },
          h('style', null, CSS),
          audio,
          h('div', { className: 'dap-status', role: 'alert' },
            h(Icon, { d: ICON_SPEAKER, size: 28 }),
            h('p', null, errorText || t('failed')),
            h('button', { className: 'dap-retry', type: 'button', onClick: retry }, t('retry')),
          ),
        );
      }

      return h('div', {
        className: 'dap-root',
        'data-dap-root': 'ready',
        tabIndex: 0,
        onKeyDown: onRootKey,
      },
        h('style', null, CSS),
        audio,
        h('div', { className: 'dap-card' },
          h('div', { className: 'dap-head' },
            h('div', { className: 'dap-title', title: name }, name),
            h('div', { className: 'dap-meta' }, metaParts.join(' · ')),
          ),
          h('div', null,
            h('div', {
              className: 'dap-progress',
              role: 'slider',
              tabIndex: 0,
              'aria-label': t('seek'),
              'aria-valuemin': 0,
              'aria-valuemax': Math.round(duration),
              'aria-valuenow': Math.round(current),
              'aria-valuetext': `${formatTime(current)} / ${formatTime(duration)}`,
              onPointerDown,
              onPointerMove,
              onPointerUp,
              onPointerCancel: onPointerUp,
              onKeyDown: onSeekKey,
            },
              h('div', { className: 'dap-track' },
                h('div', { className: 'dap-fill', style: { width: `${ratio * 100}%` } }),
                h('div', { className: 'dap-thumb', style: { left: `${ratio * 100}%` } }),
              ),
            ),
            h('div', { className: 'dap-times' },
              h('span', null, formatTime(current)),
              h('span', null, formatTime(duration)),
            ),
          ),
          h('div', { className: 'dap-transport' },
            h('button', {
              className: 'dap-btn', type: 'button', 'aria-label': t('prev'),
              onClick: goPrev, disabled: !hasPrev,
            }, h(Icon, { d: ICON_PREV })),
            h('button', {
              className: 'dap-play', type: 'button',
              'aria-label': playing ? t('pause') : t('play'),
              onClick: togglePlay,
            }, h(Icon, { d: playing ? ICON_PAUSE : ICON_PLAY, size: 22 })),
            h('button', {
              className: 'dap-btn', type: 'button', 'aria-label': t('next'),
              onClick: goNext, disabled: !hasNext,
            }, h(Icon, { d: ICON_NEXT })),
            h('div', { className: 'dap-volume' },
              h('button', {
                className: 'dap-btn', type: 'button', 'aria-label': t('volume'),
                onClick: () => setVolume(volume > 0 ? 0 : 1),
              }, h(Icon, { d: volume > 0 ? ICON_SPEAKER : ICON_MUTED, size: 18 })),
              h('input', {
                className: 'dap-range', type: 'range', min: 0, max: 1, step: 0.01,
                value: volume, 'aria-label': t('volume'),
                onChange: (event) => setVolume(Number(event.target.value)),
              }),
            ),
          ),
          h('div', { className: 'dap-list' },
            h('div', { className: 'dap-list-head' },
              playlist.length > 0 ? `${t('playlistTitle')} · ${playlist.length}` : t('playlistTitle'),
            ),
            listState === 'loading'
              ? h('div', { className: 'dap-empty' }, t('loadingList'))
              : playlist.length <= 1
                ? h('div', { className: 'dap-empty' }, t('emptyPlaylist'))
                : h('div', { className: 'dap-rows' }, playlist.map((item) => {
                  const active = track && track.path === item.path;
                  const known = active && duration > 0 ? duration : durationCache.get(item.path);
                  return h('button', {
                    key: item.path,
                    type: 'button',
                    className: `dap-row${active ? ' is-active' : ''}`,
                    'aria-current': active ? 'true' : undefined,
                    title: item.name,
                    onClick: () => playPath(item.path),
                  },
                    h('span', { className: 'dap-row-icon' },
                      active && playing ? h(Equalizer) : h(Icon, { d: ICON_PLAY, size: 14 })),
                    h('span', { className: 'dap-row-name' }, item.name),
                    h('span', { className: 'dap-row-time' }, known ? formatTime(known) : '—'),
                  );
                })),
          ),
        ),
      );
    }

    // ── plugin ───────────────────────────────────────────────────────────────

    return {
      inject: ['slots', 'locale', 'documentPreviews', 'remote', 'remote.workspaceFiles'],
      apply(ctx) {
        const t = ctx.locale.bind(NS);

        ctx.effect(
          () => ctx.locale.register(NS, { ru: RU, en: EN }),
          'dsh-audio-player: dictionaries',
        );

        ctx.effect(
          () => ctx.documentPreviews.register({
            id: BODY_ID,
            extensions: AUDIO_EXTENSIONS,
            binaryExtensions: AUDIO_EXTENSIONS,
            priority: 'extension',
            title: () => t('title'),
            loading: 'bytes-complete',
            wrap: false,
          }),
          'dsh-audio-player: metadata',
        );

        ctx.effect(
          () => ctx.slots.inject('sidebar.right.tab.document', () => ctx.slots.register({
            name: 'sidebar.right.tab.document',
            key: BODY_ID,
            locale: NS,
            inject: (sessionId) => ({
              listAudio: (dir, signal) => ctx.remote.workspaceFiles.list(sessionId, dir, signal),
              readAudio: (path, signal) => ctx.remote.workspaceFiles.readBytes(sessionId, path, {}, signal),
            }),
          }, AudioBody)),
          'dsh-audio-player: body',
        );
      },
    };
  },
});
