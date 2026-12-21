import { useEffect, useLayoutEffect, useRef } from 'react';
import { refreshFrame, registerFrame, useFramed, type FrameShow } from '../stage/director';

/**
 * A framed figure for the particles, on phones only (wide screens draw the
 * shapes behind the page instead, and render nothing here). The one stage
 * canvas moves into whichever frame holds most of the screen; the others keep
 * a still of the shape they last showed. The frame's section is the part of
 * the page whose scroll turns its shape.
 */
export function StageFrame({ show, label, className, wrap = false }: { show: FrameShow; label?: string; className?: string; wrap?: boolean }) {
  const framed = useFramed();
  const box = useRef<HTMLElement>(null);
  const slot = useRef<HTMLDivElement>(null);
  const still = useRef<HTMLCanvasElement>(null);
  const latest = useRef(show);
  latest.current = show;

  useLayoutEffect(() => {
    if (!framed || !box.current || !slot.current || !still.current) return;
    return registerFrame(box.current, slot.current, still.current, () => latest.current);
  }, [framed]);

  // A different logo (the Work list's row on the middle line): shown at once if this frame has the stage.
  const key = 'project' in show ? `p:${show.project}` : 'picture' in show ? `i:${show.picture}` : `s:${show.shape}`;
  useEffect(() => {
    if (box.current) refreshFrame(box.current);
  }, [key]);

  if (!framed) return null;
  const figure = (
    <figure ref={box} className={`stage-frame${className ? ` ${className}` : ''}`} aria-hidden="true">
      <canvas ref={still} className="stage-still" />
      {/* Empty on purpose: the director puts the stage's canvas here. */}
      <div ref={slot} className="stage-slot" />
      {label && (
        <figcaption>
          <i />
          {label}
        </figcaption>
      )}
    </figure>
  );
  // `wrap`: in the page's text column, where the frame's parent is full width.
  return wrap ? <div className="wrap">{figure}</div> : figure;
}
