import { shapes, viewBox } from './geometry.ts';

export interface MapView {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
}

interface MapOptions {
  target?: string;
  guess?: string;
  onPick?: (code: string) => void;
  onPreview?: () => void;
  view?: MapView;
}

interface Point { x: number; y: number }

const svgNS = 'http://www.w3.org/2000/svg';
const maxScale = 64;
const [minX, minY, width, height] = viewBox;
const center: Point = { x: minX + width / 2, y: minY + height / 2 };
const wholeMap: MapView = { ...center, scale: 1 };
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function svgElement<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string>) {
  const node = document.createElementNS(svgNS, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  return node;
}

export function createMap(options: MapOptions) {
  const element = document.createElement('div');
  element.className = 'county-map';
  const svg = svgElement('svg', {
    viewBox: viewBox.join(' '), preserveAspectRatio: 'xMidYMid meet',
    role: 'group', 'aria-label': 'County map', tabindex: '0',
  });
  const world = svgElement('g', { 'fill-rule': 'evenodd' });
  const paths = new Map<string, SVGPathElement>();
  for (const shape of shapes) {
    const path = svgElement('path', { d: shape.d, 'data-code': shape.code, class: 'county-map__county' });
    paths.set(shape.code, path);
    world.append(path);
  }
  const target = shapes.find(shape => shape.code === options.target);
  const guess = shapes.find(shape => shape.code === options.guess && shape !== target);
  const highlightLayer = svgElement('g', { 'aria-hidden': 'true' });
  const markerLayer = svgElement('g', { 'aria-hidden': 'true' });
  const city = [target, guess].find(shape => shape?.code === 'city-of-london');
  for (const [kind, shape] of [['guess', guess], ['target', target]] as const) {
    if (!shape) continue;
    if (kind === 'target') highlightLayer.append(svgElement('path', { d: shape.d, class: 'county-map__halo' }));
    highlightLayer.append(svgElement('path', { d: shape.d, class: `county-map__highlight county-map__highlight--${kind}` }));
  }
  if (city) {
    markerLayer.append(
      svgElement('circle', { class: 'county-map__marker county-map__halo' }),
      svgElement('circle', { class: `county-map__marker county-map__marker--${city === target ? 'target' : 'guess'}` }),
    );
  }
  world.append(highlightLayer);
  svg.append(world, markerLayer);
  element.append(svg);

  let view = wholeMap;
  function setView(next: MapView) {
    view = next;
    world.setAttribute('transform', `translate(${center.x} ${center.y}) scale(${view.scale}) translate(${-view.x} ${-view.y})`);
    if (city) {
      for (const ring of markerLayer.children) {
        ring.setAttribute('cx', String(center.x + (city.x - view.x) * view.scale));
        ring.setAttribute('cy', String(center.y + (city.y - view.y) * view.scale));
        ring.setAttribute('r', String(Math.min(width, height) * 0.02));
      }
    }
  }
  setView(options.view ?? wholeMap);

  // On feedback, inspect the mounted viewport (including any SVG letterboxing).
  // Leave the camera alone if the interior point or a visible patch of the county is on screen.
  let checkFeedback = Boolean(options.view && target);
  function fitFeedback() {
    if (!checkFeedback || !target || !svg.isConnected) return;
    const matrix = world.getScreenCTM();
    const viewport = svg.getBoundingClientRect();
    if (!matrix || !viewport.width || !viewport.height) return;
    checkFeedback = false;
    const project = (x: number, y: number) => new DOMPoint(x, y).matrixTransform(matrix);
    const overlay = controls.getBoundingClientRect();
    const visible = ({ x, y }: Point) => x > viewport.left && x < viewport.right && y > viewport.top && y < viewport.bottom &&
      (x < overlay.left || x > overlay.right || y < overlay.top || y > overlay.bottom);
    if (visible(project(target.x, target.y))) return;
    const path = paths.get(target.code)!;
    const bounds = path.getBBox();
    const topLeft = project(bounds.x, bounds.y);
    const bottomRight = project(bounds.x + bounds.width, bounds.y + bounds.height);
    const left = Math.max(topLeft.x, viewport.left);
    const right = Math.min(bottomRight.x, viewport.right);
    const top = Math.max(topLeft.y, viewport.top);
    const bottom = Math.min(bottomRight.y, viewport.bottom);
    if (right > left && bottom > top) {
      const inverse = matrix.inverse();
      for (let row = 0; row < 7; row++) {
        for (let col = 0; col < 7; col++) {
          const sample = new DOMPoint(left + (col + 0.5) * (right - left) / 7, top + (row + 0.5) * (bottom - top) / 7);
          if (visible(sample) && path.isPointInFill(sample.matrixTransform(inverse))) return;
        }
      }
    }
    // If a wrong answer also needs explaining, keep both shapes in the reframed view.
    const other = guess ? paths.get(guess.code)!.getBBox() : bounds;
    const x = Math.min(bounds.x, other.x);
    const y = Math.min(bounds.y, other.y);
    const spanX = Math.max(bounds.x + bounds.width, other.x + other.width) - x;
    const spanY = Math.max(bounds.y + bounds.height, other.y + other.height) - y;
    const scale = clamp(Math.min(width / spanX, height / spanY) * 0.72, 1, 8);
    setView(scale === 1 ? wholeMap : { x: x + spanX / 2, y: y + spanY / 2, scale });
  }
  if (checkFeedback) requestAnimationFrame(fitFeedback);
  function toViewport(point: Point) {
    const matrix = svg.getScreenCTM();
    return matrix ? new DOMPoint(point.x, point.y).matrixTransform(matrix.inverse()) : null;
  }
  function transformView(requestedScale: number, previous = center, destination = previous, base = view) {
    const scale = clamp(requestedScale, 1, maxScale);
    if (scale === 1) {
      setView(wholeMap);
      return;
    }
    setView({
      scale,
      x: clamp(base.x + (previous.x - center.x) / base.scale - (destination.x - center.x) / scale, minX, minX + width),
      y: clamp(base.y + (previous.y - center.y) / base.scale - (destination.y - center.y) / scale, minY, minY + height),
    });
  }

  svg.addEventListener('wheel', event => {
    if (event.deltaY === 0) return;
    event.preventDefault();
    if (pointers.size) markGesture();
    const point = toViewport({ x: event.clientX, y: event.clientY });
    if (!point) return;
    const units = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? svg.clientHeight : 1;
    transformView(view.scale * Math.exp(-event.deltaY * units * (event.ctrlKey ? 0.008 : 0.0025)), point);
  }, { passive: false });

  const zoomStep = 1.65;
  const zoomIn = () => transformView(view.scale * zoomStep);
  const zoomOut = () => transformView(view.scale / zoomStep);
  const reset = () => setView(wholeMap);
  const onPick = options.onPick;
  const zoomHelp = 'Plus and minus zoom; zero resets the view.';
  const pickHelp = options.onPreview ? 'Arrow keys preview counties; Enter selects, then Enter confirms. Escape clears.'
    : 'Arrow keys cycle counties; Enter selects.';
  svg.setAttribute('aria-description', onPick ? `${pickHelp} ${zoomHelp}` : zoomHelp);
  // Sweep north to south rather than giving away names through alphabetical order.
  const order = [...shapes].sort((a, b) => a.y - b.y || a.x - b.x);
  const preview = svgElement('path', { class: 'county-map__highlight county-map__highlight--focus' });
  const selection = svgElement('path', { class: 'county-map__highlight county-map__highlight--selected' });
  function showHighlight(highlight: SVGPathElement, code: string, d: string) {
    highlight.setAttribute('d', d);
    highlight.setAttribute('stroke-width', code === 'city-of-london' ? '10' : '2');
    highlightLayer.append(highlight);
  }
  function setSelection(code?: string) {
    const shape = shapes.find(candidate => candidate.code === code);
    if (!shape) return selection.remove();
    clearPreview();
    showHighlight(selection, shape.code, shape.d);
  }
  let index = -1;
  function clearPreview() {
    index = -1;
    preview.remove();
  }
  svg.addEventListener('blur', clearPreview);
  svg.addEventListener('pointerdown', clearPreview);
  svg.addEventListener('wheel', clearPreview, { passive: true });
  svg.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return;
    switch (event.key) {
      case 'ArrowRight': case 'ArrowDown': case 'ArrowLeft': case 'ArrowUp': {
        if (!onPick) return;
        const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1;
        if (index < 0 && step < 0) index = 0;
        index = (index + step + order.length) % order.length;
        const shape = order[index];
        options.onPreview?.();
        showHighlight(preview, shape.code, shape.d);
        break;
      }
      case 'Enter':
        if (!onPick || index < 0 || event.shiftKey) return;
        event.preventDefault();
        if (!event.repeat) onPick(order[index].code);
        return;
      case 'Escape':
        if (index < 0 || event.shiftKey) return;
        event.preventDefault();
        clearPreview();
        return;
      case '+': case '=': zoomIn(); break;
      case '-': zoomOut(); break;
      case '0': reset(); break;
      default: return;
    }
    event.preventDefault();
    if (index >= 0 && view.scale > 1) {
      const { x, y } = order[index];
      setView({ x, y, scale: view.scale });
    }
  });

  const controls = document.createElement('div');
  controls.className = 'county-map__controls';
  for (const [label, glyph, action] of [
    ['Zoom in', '+', zoomIn], ['Zoom out', '−', zoomOut], ['Reset map view', '↺', reset],
  ] as const) {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-label', label);
    button.title = label;
    button.textContent = glyph;
    button.addEventListener('click', action);
    controls.append(button);
  }
  element.append(controls);

  if (onPick) element.classList.add('county-map--interactive');
  function codeAt(point: Point) {
    const path = svg.ownerDocument.elementFromPoint(point.x, point.y)?.closest<SVGPathElement>('path[data-code]');
    return path && world.contains(path) ? path.dataset.code : undefined;
  }
  const clientPoint = (event: PointerEvent): Point => ({ x: event.clientX, y: event.clientY });
  const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
  const midpoint = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const pointers = new Map<number, { start: Point; last: Point; code: string | undefined }>();
  let moved = false;
  const dragThreshold = 5; // CSS pixels, independent of zoom and display density.

  // Moves arrive one finger at a time. Never use an intermediate clamped view as the next baseline.
  function pinchBaseline() {
    const [a, b] = pointers.values();
    if (!a || !b) return;
    return { a, b, view, origin: toViewport(midpoint(a.last, b.last)), span: Math.max(distance(a.last, b.last), 1) };
  }
  let pinch: ReturnType<typeof pinchBaseline>;

  function markGesture() {
    moved = true;
    element.classList.add('county-map--gesturing');
  }
  svg.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    // Keep compatibility mouse events from moving focus after a touch pick.
    if (event.pointerType === 'touch') event.preventDefault();
    const point = clientPoint(event);
    if (pointers.size === 0) moved = false;
    else markGesture();
    pointers.set(event.pointerId, { start: point, last: point, code: onPick ? codeAt(point) : undefined });
    pinch = pinchBaseline();
    svg.setPointerCapture(event.pointerId);
  });
  svg.addEventListener('pointermove', event => {
    const pointer = pointers.get(event.pointerId);
    if (!pointer) return;
    const next = clientPoint(event);
    const last = pointer.last;
    pointer.last = next;
    if (pinch) {
      const { a, b, origin, span, view: base } = pinch;
      const destination = toViewport(midpoint(a.last, b.last));
      if (origin && destination) transformView(base.scale * distance(a.last, b.last) / span, origin, destination, base);
    } else if (moved || distance(pointer.start, next) >= dragThreshold) {
      const previous = toViewport(moved ? last : pointer.start);
      const destination = toViewport(next);
      markGesture();
      if (previous && destination) transformView(view.scale, previous, destination);
    }
  });

  function forgetPointer(event: PointerEvent) {
    if (!pointers.delete(event.pointerId)) return;
    pinch = pinchBaseline();
    if (pointers.size === 0) element.classList.remove('county-map--gesturing');
  }
  svg.addEventListener('pointercancel', forgetPointer);
  svg.addEventListener('lostpointercapture', forgetPointer);
  svg.addEventListener('pointerup', event => {
    const pointer = pointers.get(event.pointerId);
    if (!pointer) return;
    forgetPointer(event);
    const point = clientPoint(event);
    // Capture retargets the browser's subsequent click; pick once from the physical release instead.
    if (event.button === 0 && !moved && pointer.code && distance(pointer.start, point) < dragThreshold &&
      pointer.code === codeAt(point)) onPick?.(pointer.code);
  });

  return { element, svg, setSelection, getView() { fitFeedback(); return { ...view }; } };
}
