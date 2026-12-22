import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Link } from 'react-router-dom';
import type { GamingVideo } from '../../types/gaming';
import { loadGamingVideos, usePortfolio } from '../data/portfolio';
import type { Portfolio } from '../data/types';
import { reducedMotion, ScrollTrigger } from '../motion/motion';
import { useScene } from '../stage/director';
import type { Pose } from '../stage/Stage';
import { track } from '../track';
import { Icon } from '../ui/Icons';
import { usePage } from '../ui/Layout';
import { picture } from '../media';
import { PhotoViewer } from '../ui/PhotoViewer';
import { StageFrame } from '../ui/StageFrame';

/*
 * The two hobby pages, opened from Home's "Beyond code" section: the art
 * gallery (/gallery) and the gaming channel (/gaming).
 *
 * Both lists load as they scroll: a first batch, then the next one as the end
 * comes near. Each tile rises into place as it scrolls into view, and its
 * picture fades in once it has loaded, over a soft shimmer until then.
 */

type Art = Portfolio['art']['items'][number];

/*
 * On wide screens the page's shape sits beside the heading; once the list
 * comes up it breaks into a loose halo round the edges (as on Home), so it is
 * never drawn across the pictures. The halo's stretch runs to the end of the
 * page, so a jump straight to the bottom lands in it too.
 */
const GALLERY_POSE: Pose = { shape: 'wave', x: 2.6, y: -0.6, scale: 0.9, rotX: 0.55, spin: 0.05, dim: 0.5, flow: 'left' };
const GAMING_POSE: Pose = { shape: 'gamepad', x: 3, y: 0.3, scale: 0.7, rotX: -0.3, rotY: -0.45, spin: 0, scrollTurn: 0.8, dim: 0.6, flow: 'right' };
const HALO: Pose = { shape: 'halo', x: 0, scale: 1, spin: 0, dim: 0.45, flow: 'out' };

/* ------------------------------------------------------------------ shared */

/**
 * Tiles rise into place as they scroll into view. Tiles that arrive together
 * follow each other a beat apart, top to bottom and left to right, so a row
 * comes in as a ripple. An IntersectionObserver rather than ScrollTrigger:
 * tiles grow as their pictures load, and the observer needs no positions
 * measured in advance, so nothing reveals early or late. New tiles (the next
 * batch, another filter) are picked up as they are added.
 */
function useTileReveal(container: RefObject<HTMLElement | null>, selector: string) {
  useEffect(() => {
    const root = container.current;
    if (!root) return;
    const watched = new WeakSet<Element>();
    const observer = reducedMotion
      ? null
      : new IntersectionObserver(
          (entries) => {
            const arriving = entries
              .filter((entry) => entry.isIntersecting)
              .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top || a.boundingClientRect.left - b.boundingClientRect.left);
            arriving.forEach((entry, order) => {
              const tile = entry.target as HTMLElement;
              tile.style.setProperty('--d', `${Math.min(order, 8) * 70}ms`);
              tile.classList.add('is-in');
              observer?.unobserve(tile);
            });
          },
          { rootMargin: '0px 0px -6% 0px', threshold: 0.1 },
        );
    const watch = () =>
      root.querySelectorAll<HTMLElement>(selector).forEach((tile) => {
        if (watched.has(tile)) return;
        watched.add(tile);
        if (observer) observer.observe(tile);
        else tile.classList.add('is-in');
      });
    watch();
    const added = new MutationObserver(watch);
    added.observe(root, { childList: true, subtree: true });
    return () => {
      observer?.disconnect();
      added.disconnect();
    };
  }, [container, selector]);
}

/**
 * A long list shown a batch at a time: the next batch is added when the end
 * of the list comes within a screen of view, until all of it is shown.
 */
function useBatches(total: number, size: number) {
  const [shown, setShown] = useState(size);
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = sentinel.current;
    if (!element || shown >= total) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setShown((count) => Math.min(total, count + size));
      },
      { rootMargin: '0px 0px 900px 0px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [shown, total, size]);
  return { shown: Math.min(shown, total), sentinel };
}

/**
 * The page grows as batches arrive and pictures load; the page's other scroll
 * animations (the heading, the particles) are measured again once it settles.
 */
function useRefreshWhenResized(element: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const target = element.current;
    if (!target) return;
    let timer = 0;
    let last = target.offsetHeight;
    const observer = new ResizeObserver(() => {
      const height = target.offsetHeight;
      if (Math.abs(height - last) < 2) return;
      last = height;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => ScrollTrigger.refresh(), 250);
    });
    observer.observe(target);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [element]);
}

/** The other hobby page, as a large link at the end of this one. */
function NextHobby({ to, kicker, title, line, tag }: { to: string; kicker: string; title: string; line: string; tag: string }) {
  return (
    <aside className="wrap hobby-next" data-track="NEXT">
      <Link to={to} onClick={() => track('NAV', 'CLICK', tag)} data-reveal>
        <span>
          <small>{kicker}</small>
          <b>{title}</b>
          <span className="muted">{line}</span>
        </span>
        <i aria-hidden="true">
          <Icon name="arrow" size={22} />
        </i>
      </Link>
    </aside>
  );
}

function BackToHobbies() {
  return (
    <Link to="/#hobbies" className="back" onClick={() => track('NAV', 'CLICK', 'BACK_TO_HOBBIES')}>
      <Icon name="arrow-left" size={16} /> Hobbies
    </Link>
  );
}

/* ----------------------------------------------------------------- gallery */

/**
 * Each picture's shape (height ÷ width), learned as it loads and kept on the
 * device, so a later visit lays the columns out right before anything loads.
 */
const RATIOS_KEY = 'gallery.ratios';
const ratios: Record<string, number> = (() => {
  try {
    return JSON.parse(localStorage.getItem(RATIOS_KEY) ?? '{}') as Record<string, number>;
  } catch {
    return {};
  }
})();
/** Until a picture's shape is known it is drawn a little taller than square, the common shape of the art. */
const GUESS = 1.25;

function learnRatio(src: string, ratio: number) {
  if (Math.abs((ratios[src] ?? 0) - ratio) < 0.005) return;
  ratios[src] = ratio;
  try {
    localStorage.setItem(RATIOS_KEY, JSON.stringify(ratios));
  } catch {
    // Storage full or blocked: the guess serves.
  }
}

/** Three columns on wide screens, two on tablets and phones. */
function useColumnCount(element: RefObject<HTMLElement | null>) {
  const [cols, setCols] = useState(() => (window.innerWidth >= 960 ? 3 : 2));
  useLayoutEffect(() => {
    const target = element.current;
    if (!target) return;
    const measure = () => setCols(target.clientWidth >= 860 ? 3 : 2);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    return () => observer.disconnect();
  }, [element]);
  return cols;
}

/**
 * Masonry by hand: each picture, in order, goes to the shortest column so far.
 * The columns are fixed once laid out, so a picture that loads taller than
 * guessed only pushes down what is under it; nothing jumps across columns.
 */
function place(items: Art[], cols: number): number[][] {
  const columns: number[][] = Array.from({ length: cols }, () => []);
  const heights = new Array<number>(cols).fill(0);
  items.forEach((item, index) => {
    const shortest = heights.indexOf(Math.min(...heights));
    columns[shortest].push(index);
    const pic = artPicture(item);
    heights[shortest] += (pic.width && pic.height ? pic.height / pic.width : ratios[item.thumb] ?? GUESS) + 0.08;
  });
  return columns;
}

/**
 * An artwork's picture for a tile: an uploaded one carries its size and its
 * smaller copies; a Flickr one comes in 400 and 800 px.
 */
function artPicture(item: Art) {
  const full = picture(item.image);
  return full.width ? full : picture(item.thumb);
}

function ArtTile({ item, sizes, onOpen }: { item: Art; sizes: string; onOpen: () => void }) {
  const pic = artPicture(item);
  // Its shape: known from an uploaded picture's name, or learned on a visit before.
  const [ratio, setRatio] = useState<number | undefined>(() => (pic.width && pic.height ? pic.height / pic.width : ratios[item.thumb]));
  const [loaded, setLoaded] = useState(false);
  const done = useRef(false);
  const onLoad = (img: HTMLImageElement) => {
    if (done.current) return;
    done.current = true;
    if (img.naturalWidth) {
      const shape = img.naturalHeight / img.naturalWidth;
      learnRatio(item.thumb, shape);
      setRatio(shape);
    }
    // Decoded off the main thread before it fades in, so the fade never stutters.
    void (img.decode?.() ?? Promise.resolve()).catch(() => undefined).then(() => setLoaded(true));
  };
  const { src, srcSet } = pic;
  return (
    <button type="button" className={`art-tile${loaded ? ' is-loaded' : ''}`} onClick={onOpen} aria-label={`View ${item.title}, ${item.medium}`}>
      <span className="art-tile-pic" style={{ aspectRatio: `1 / ${ratio ?? GUESS}` }}>
        <img
          src={src}
          srcSet={srcSet}
          sizes={srcSet ? sizes : undefined}
          alt=""
          loading="lazy"
          decoding="async"
          ref={(img) => {
            // Already in the browser's cache: complete before React could listen.
            if (img?.complete && img.naturalWidth) onLoad(img);
          }}
          onLoad={(event) => onLoad(event.currentTarget)}
          onError={() => setLoaded(true)}
        />
      </span>
      <span className="art-tile-cap">
        {item.title}
        <small>{item.medium}</small>
      </span>
    </button>
  );
}

function Gallery({ items, onOpen }: { items: Art[]; onOpen: (index: number) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const cols = useColumnCount(box);
  const columns = useMemo(() => place(items, cols), [items, cols]);
  const { shown, sentinel } = useBatches(items.length, 12);
  useTileReveal(box, '.art-tile');
  const sizes = cols === 3 ? '(min-width: 1320px) 400px, 31vw' : '47vw';
  return (
    <>
      <div ref={box} className="gallery" style={{ ['--cols' as string]: cols }}>
        {columns.map((column, c) => (
          <div key={c} className="gallery-col">
            {column
              .filter((index) => index < shown)
              .map((index) => (
                <ArtTile key={items[index].thumb} item={items[index]} sizes={sizes} onOpen={() => onOpen(index)} />
              ))}
          </div>
        ))}
      </div>
      {shown < items.length && <div ref={sentinel} className="list-sentinel" aria-hidden="true" />}
    </>
  );
}

/** Every artwork, filterable by medium, with a full-screen viewer. */
export function GalleryPage() {
  const data = usePortfolio();
  const root = useRef<HTMLElement>(null);
  const head = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const items = data.art.items;
  const [medium, setMedium] = useState('all');
  const [open, setOpen] = useState<number | null>(null);
  const media = useMemo(() => [...new Set(items.map((item) => item.medium))], [items]);
  const list = useMemo(() => (medium === 'all' ? items : items.filter((item) => item.medium === medium)), [items, medium]);

  usePage(root, {
    title: `Gallery · ${data.person.display_name}`,
    page: 'GALLERY',
    pose: GALLERY_POSE,
  });
  useScene(head, GALLERY_POSE);
  useScene(body, HALO, true, 'top 70%');
  useRefreshWhenResized(root);

  return (
    <main ref={root} className="page hobby-page gallery-page">
      <header ref={head} className="wrap page-head" data-track="HEAD">
        <BackToHobbies />
        <p className="kicker" data-reveal>
          Gallery · {items.length} artworks
        </p>
        <h1 data-split="chars">Drawn, painted, photographed.</h1>
        <p className="lede" data-reveal>
          {data.art.line} Tap any piece to see it full size.
        </p>
        <StageFrame show={{ shape: 'wave', rotX: 0.55, spin: 0.05, flow: 'left', scale: 0.8 }} label="Brush strokes" />
        <div className="filters" role="tablist" aria-label="Medium" data-reveal>
          {['all', ...media].map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={medium === id}
              className={medium === id ? 'is-on' : ''}
              onClick={() => {
                setMedium(id);
                track('FILTER', 'CLICK', `ART_${id.toUpperCase().replace(/\s+/g, '_')}`);
              }}
            >
              {id === 'all' ? 'All' : id}
              <small>{id === 'all' ? items.length : items.filter((item) => item.medium === id).length}</small>
            </button>
          ))}
        </div>
      </header>

      <div ref={body}>
        <section className="wrap hobby-list" data-track="ART">
          {/* A new filter lays the wall out afresh, and its tiles rise in again. */}
          <Gallery
            key={medium}
            items={list}
            onOpen={(index) => {
              setOpen(index);
              track('ART_ITEM', 'CLICK', list[index].title);
            }}
          />
        </section>

        <NextHobby
          to="/gaming"
          kicker="Next · gaming"
          title={data.gaming.channel}
          line={data.gaming.line}
          tag="GALLERY_TO_GAMING"
        />
      </div>

      {open !== null && (
        <PhotoViewer
          photos={list.map((item) => ({ src: picture(item.image).full, thumb: artPicture(item).small, title: item.title, caption: item.medium }))}
          index={open}
          onIndex={setOpen}
          onClose={() => setOpen(null)}
        />
      )}
    </main>
  );
}

/* ------------------------------------------------------------------ gaming */

type Kind = 'all' | 'video' | 'short' | 'stream';
const KIND_LABEL: Record<Kind, string> = { all: 'All', video: 'Videos', short: 'Shorts', stream: 'Streams' };

function VideoTile({ video }: { video: GamingVideo }) {
  const [loaded, setLoaded] = useState(false);
  return (
    <a
      href={video.video_url}
      target="_blank"
      rel="noreferrer"
      className={`video${loaded ? ' is-loaded' : ''}`}
      onClick={() => track('GAMING_VIDEO', 'CLICK', video.video_title)}
    >
      <span className="video-thumb">
        <img
          src={video.video_thumbnail}
          alt=""
          loading="lazy"
          decoding="async"
          ref={(img) => {
            if (img?.complete && img.naturalWidth && !loaded) setLoaded(true);
          }}
          onLoad={() => setLoaded(true)}
          onError={() => setLoaded(true)}
        />
        <i>
          <Icon name="play" size={16} />
        </i>
        {video.video_type === 'short' && <em className="video-kind">Short</em>}
      </span>
      <span className="video-title">{video.video_title}</span>
      <span className="video-meta">
        {video.video_view_count.toLocaleString('en')} views ·{' '}
        {new Date(video.video_publishTime).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}
      </span>
    </a>
  );
}

function VideoGrid({ videos }: { videos: GamingVideo[] }) {
  const box = useRef<HTMLDivElement>(null);
  const { shown, sentinel } = useBatches(videos.length, 18);
  useTileReveal(box, '.video');
  return (
    <>
      <div ref={box} className="videos">
        {videos.slice(0, shown).map((video) => (
          <VideoTile key={video.video_url} video={video} />
        ))}
      </div>
      {shown < videos.length && <div ref={sentinel} className="list-sentinel" aria-hidden="true" />}
    </>
  );
}

/** The gaming channel: every video, newest or most watched first, by kind. */
export function GamingPage() {
  const data = usePortfolio();
  const root = useRef<HTMLElement>(null);
  const head = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [videos, setVideos] = useState<GamingVideo[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [sort, setSort] = useState<'new' | 'top'>('new');
  const [kind, setKind] = useState<Kind>('all');

  usePage(root, {
    title: `Gaming · ${data.person.display_name}`,
    page: 'GAMING',
    pose: GAMING_POSE,
  });
  useScene(head, GAMING_POSE);
  useScene(body, HALO, true, 'top 70%');
  useRefreshWhenResized(root);

  useEffect(() => {
    loadGamingVideos()
      .then((value) => setVideos(value.pages.flatMap((page) => page.videos)))
      .catch(() => {
        setVideos([]);
        setFailed(true);
      });
  }, []);

  const all = videos ?? [];
  const kinds = (['all', 'video', 'short', 'stream'] as const).filter(
    (id) => id === 'all' || all.some((video) => (video.video_type ?? 'video') === id),
  );
  const list = useMemo(
    () =>
      all
        .filter((video) => kind === 'all' || (video.video_type ?? 'video') === kind)
        .sort((a, b) => (sort === 'top' ? b.video_view_count - a.video_view_count : b.video_publishTime.localeCompare(a.video_publishTime))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [videos, sort, kind],
  );
  const views = all.reduce((sum, video) => sum + video.video_view_count, 0) || data.gaming.stats.views;

  return (
    <main ref={root} className="page hobby-page gaming-page">
      <header ref={head} className="wrap page-head" data-track="HEAD">
        <BackToHobbies />
        <p className="kicker" data-reveal>
          Gaming · @{data.gaming.handle}
        </p>
        <h1 data-split="chars">{data.gaming.channel}</h1>
        <p className="lede" data-reveal>
          {data.gaming.line}
        </p>
        <StageFrame show={{ shape: 'gamepad', rotX: -0.3, rotY: -0.45, spin: 0, scrollTurn: 0.8, flow: 'right' }} label="Player one" />
        <div className="gaming-stats" data-reveal="stagger">
          <div>
            <b>{(videos?.length || data.gaming.stats.videos).toLocaleString('en')}</b>
            <span>videos</span>
          </div>
          <div>
            <b>{views.toLocaleString('en')}</b>
            <span>views</span>
          </div>
          <a className="btn btn-solid" href={data.gaming.url} target="_blank" rel="noreferrer" onClick={() => track('SOCIAL', 'CLICK', 'YOUTUBE_GAMING')}>
            <Icon name="play" size={14} /> Watch on YouTube
          </a>
        </div>
        <div className="gaming-controls" data-reveal>
          <div className="filters" role="tablist" aria-label="Kind">
            {kinds.map((id) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={kind === id}
                className={kind === id ? 'is-on' : ''}
                onClick={() => {
                  setKind(id);
                  track('FILTER', 'CLICK', `GAMING_KIND_${id.toUpperCase()}`);
                }}
              >
                {KIND_LABEL[id]}
                <small>{id === 'all' ? all.length : all.filter((video) => (video.video_type ?? 'video') === id).length}</small>
              </button>
            ))}
          </div>
          <div className="filters" role="tablist" aria-label="Order">
            {(['new', 'top'] as const).map((id) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={sort === id}
                className={sort === id ? 'is-on' : ''}
                onClick={() => {
                  setSort(id);
                  track('FILTER', 'CLICK', `GAMING_${id.toUpperCase()}`);
                }}
              >
                {id === 'new' ? 'Newest' : 'Most watched'}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div ref={body}>
        <section className="wrap hobby-list" data-track="GAMING">
          {videos === null ? (
            // Loading: the grid's shape, shimmering, so nothing jumps when it fills.
            <div className="videos" aria-hidden="true">
              {Array.from({ length: 8 }, (_, index) => (
                <span key={index} className="video is-in is-skeleton">
                  <span className="video-thumb" />
                  <span className="skeleton-line" />
                  <span className="skeleton-line is-short" />
                </span>
              ))}
            </div>
          ) : failed ? (
            <p className="lede muted">
              The video list couldn't load just now.{' '}
              <a href={data.gaming.url} target="_blank" rel="noreferrer">
                Watch on YouTube
              </a>{' '}
              instead.
            </p>
          ) : (
            <VideoGrid key={`${kind}:${sort}`} videos={list} />
          )}
        </section>

        <NextHobby to="/gallery" kicker="Next · art" title="The gallery" line={data.art.line} tag="GAMING_TO_GALLERY" />
      </div>
    </main>
  );
}
