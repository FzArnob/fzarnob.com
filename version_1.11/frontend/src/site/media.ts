/**
 * Pictures, wherever they come from, as the page should load them.
 *
 * Pictures uploaded in the admin are files of the site at /media/, named with
 * their size, with smaller copies beside them (made in the admin, see
 * worker/src/media.ts):
 *
 *   /media/sunset-3f9a2c1b_2560x1440.webp        the full picture: the viewer and downloads
 *   /media/sunset-3f9a2c1b_2560x1440.w1200.webp  pages
 *   /media/sunset-3f9a2c1b_2560x1440.w480.webp   thumbnails and lists
 *
 * so a page asks for the smallest that looks sharp (srcset), and knows the
 * picture's shape before it loads (no jumping). Flickr pictures come in
 * 400 and 800 px under the same name. Anything else loads as it is.
 */

const MEDIA = /^\/media\/([a-z0-9-]+_(\d+)x(\d+))(?:\.w\d+)?\.webp$/;
/** The widths of the smaller copies (each made only when the picture is wider). */
export const MEDIA_WIDTHS = [480, 1200];

/** A path from the content as an address: "view/static/x.png" → "/view/static/x.png". */
export function assetUrl(path: string): string {
  if (!path) return '';
  if (/^(https?:|data:|blob:)/.test(path) || path.startsWith('/')) return path;
  return '/' + path;
}

export interface Picture {
  /** What an <img> asks for first. */
  src: string;
  srcSet?: string;
  /** The smallest copy (a thumbnail, the viewer's placeholder). */
  small: string;
  /** The full picture: the viewer, downloads. */
  full: string;
  width?: number;
  height?: number;
}

export function picture(path: string): Picture {
  const url = assetUrl(path);
  const media = MEDIA.exec(url);
  if (media) {
    const base = `/media/${media[1]}`;
    const width = Number(media[2]);
    const height = Number(media[3]);
    const copies = MEDIA_WIDTHS.filter((w) => w < width);
    const full = `${base}.webp`;
    return {
      src: copies.length ? `${base}.w${copies[copies.length - 1]}.webp` : full,
      srcSet: [...copies.map((w) => `${base}.w${w}.webp ${w}w`), `${full} ${width}w`].join(', '),
      small: copies.length ? `${base}.w${copies[0]}.webp` : full,
      full,
      width,
      height,
    };
  }
  if (/staticflickr\.com\//.test(url)) {
    const base = url.replace(/(_[a-z])?\.(jpe?g|png)$/, '');
    // The original ("_o") has its own name; the sized copies share the plain one.
    if (/_o\.(jpe?g|png)$/.test(url)) return { src: url, small: url, full: url };
    return { src: `${base}_w.jpg`, srcSet: `${base}_w.jpg 400w, ${base}_c.jpg 800w`, small: `${base}_w.jpg`, full: url };
  }
  return { src: url, small: url, full: url };
}
