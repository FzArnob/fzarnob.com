/*
 * The content editor: a section of portfolio.json as a form, built from the
 * data itself. Words become text boxes (long ones grow as you type), yes/no
 * becomes a switch, lists of words become tags, lists of things become cards
 * that open, move, copy and go, and pictures become a picture with Upload.
 *
 * Pictures are made ready here, in the browser, before they are sent: the full
 * picture (at most 2560 px on its long side) and copies 480 and 1200 px wide,
 * all WebP. The site shows the small copies in lists and pages, and the full
 * one only in the viewer and for downloads. They are kept by the admin until
 * Sync live, which publishes them with the content as files of the site.
 *
 * Saving sends the section in the background; "Edit as JSON" shows the raw
 * text for anything the form doesn't cover. No dependencies.
 */
(function () {
  'use strict';

  var root = document.getElementById('cms');
  var source = document.getElementById('cms-data');
  if (!root || !source) return;
  var DATA = JSON.parse(source.textContent);
  var SELF = root.dataset.self;
  var CSRF = root.dataset.csrf;
  var form = document.getElementById('cms-form');
  var saveButton = document.getElementById('cms-save');
  var modeButton = document.getElementById('cms-mode');
  var statusBox = document.getElementById('cms-status');
  var problemsBox = document.getElementById('cms-problems');

  var value = clone(DATA.value);
  var saved = JSON.stringify(DATA.value);
  var jsonMode = false;

  /* ---------------------------------------------------------------- helpers */

  function clone(v) {
    return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  }
  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var v = attrs[key];
        if (v === undefined || v === null || v === false) return;
        if (key === 'class') node.className = v;
        else if (key === 'text') node.textContent = v;
        else if (key === 'html') node.innerHTML = v;
        else if (key.slice(0, 2) === 'on') node.addEventListener(key.slice(2), v);
        else if (v === true) node.setAttribute(key, '');
        else node.setAttribute(key, v);
      });
    }
    (children || []).forEach(function (child) {
      if (child === null || child === undefined || child === false) return;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    });
    return node;
  }
  var ICONS = {
    up: 'M12 19V5M6 11l6-6 6 6',
    down: 'M12 5v14M6 13l6 6 6-6',
    copy: 'M9 9h10v10H9zM5 15V5h10',
    trash: 'M5 7h14M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
    plus: 'M12 5v14M5 12h14',
    chevron: 'M6 9l6 6 6-6',
    grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
    upload: 'M12 16V4M7 9l5-5 5 5M4 20h16',
    cloud: 'M7 18a5 5 0 1 1 .9-9.9A6 6 0 0 1 19 10a4 4 0 0 1-1 7.9M12 12v8M9 15l3-3 3 3',
    x: 'M6 6l12 12M18 6L6 18',
    image: 'M4 5h16v14H4zM4 15l5-5 4 4 3-3 4 4M15 9h.01',
  };
  function icon(name, size) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', size || 16);
    svg.setAttribute('height', size || 16);
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = '<path d="' + ICONS[name] + '" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>';
    return svg;
  }
  function iconButton(name, label, onclick, extra) {
    return el('button', { type: 'button', class: 'cms-icon ' + (extra || ''), title: label, 'aria-label': label, onclick: onclick }, [icon(name)]);
  }

  // Field names, made readable: "short_intro" → "Short intro"; some get a better name.
  var NAMES = {
    full_name: 'Full name', display_name: 'Name shown on the site', photo: 'Photo', resume: 'Resume file', links: 'Links',
    short_intro: 'Short intro', intro: 'Intro', thesis: 'What I believe', headline: 'Headline', roles: 'Roles', about: 'About (paragraphs)',
    principles: 'Principles', availability: 'Availability', slug: 'Address (slug)', tagline: 'Tagline', kind: 'Kind', status: 'Status',
    visibility: 'Visibility', featured: 'Featured', order: 'Order', period: 'Period', start: 'From', end: 'To', role: 'Role', summary: 'Summary',
    story: 'Story', problem: 'Problem', people: 'Who it is for', approach: 'Approach', features: 'Features', ai: 'AI', models: 'Models',
    does: 'What the AI does', architecture: 'Architecture', part: 'Part', detail: 'Detail', stack: 'Stack', results: 'Results',
    engineering: 'Engineering problems', fix: 'Fix', result: 'Result', media: 'Pictures and video', cover: 'Cover picture',
    images: 'Screenshots', video: 'Video', live: 'Live site', source: 'Source code', download: 'Download', org: 'Company', url: 'Web address',
    type: 'Type', line: 'One line', points: 'Points', projects: 'Projects', school: 'School', degree: 'Degree', field: 'Field', note: 'Note',
    items: 'Items', title: 'Title', medium: 'Medium', image: 'Picture', thumb: 'Small picture', channel: 'Channel', handle: 'Handle',
    stats: 'Numbers', quote: 'Recommendation', name: 'Name', relation: 'How you worked together', date: 'Date', email: 'Email',
    phone: 'Phone', whatsapp: 'WhatsApp', references: 'References', suggestions: 'Suggested questions', value: 'Value', suffix: 'After the number',
    label: 'Label', basis: 'How it is counted', since: 'Since (year)', used_in: 'Used in projects', group: 'Group', caption: 'Caption',
    src: 'Picture', steps: 'Steps', text: 'Text', id: 'Id',
  };
  function nameOf(key) {
    if (NAMES[key]) return NAMES[key];
    var words = String(key).replace(/_/g, ' ');
    return words.charAt(0).toUpperCase() + words.slice(1);
  }

  // Path patterns ("projects.*.media.cover") for fields that need a particular editor.
  var HINTS = {
    'testimonials.*.featured': { kind: 'toggle', label: 'Show on Home', help: 'Home shows up to 8; the rest are behind the LinkedIn button.' },
    'testimonials.*.quote': { kind: 'long' },
    'testimonials.*.date': { placeholder: '2026-12-14', help: 'Not shown on the site; keeps the newest first.' },
    'testimonials.*.photo': { label: 'Profile picture' },
    'testimonials.*.url': { label: 'Their LinkedIn', placeholder: 'https://www.linkedin.com/in/…/details/recommendations/?detailScreenTabIndex=1', help: 'Where their name and picture lead: the recommendations they have given.' },
    'art.items.*.thumb': { hiddenWhenMedia: 'image' },
    'projects.*.period.start': { placeholder: '2025-09' },
    'projects.*.period.end': { placeholder: 'empty while it goes on' },
    'career.*.period.start': { placeholder: '2025-09' },
    'career.*.period.end': { placeholder: 'empty while it goes on' },
    'education.*.period.start': { placeholder: '2018' },
    'projects.*.group': { kind: 'choice', from: 'groups' },
    'projects.*.stack': { kind: 'map' },
    'toolbox.*.used_in': { kind: 'tags', from: 'slugs' },
    'career.*.projects': { kind: 'tags', from: 'slugs' },
  };
  function hintFor(path) {
    var key = [DATA.section].concat(path).map(function (p) { return typeof p === 'number' ? '*' : p; }).join('.');
    return HINTS[key] || {};
  }

  var IMAGE_KEYS = /^(photo|image|thumb|cover|images|src|avatar|picture|logo)$/;
  function looksLikePicture(v) {
    return typeof v === 'string' && (/^\/media\//.test(v) || /\.(png|jpe?g|webp|gif|avif|svg)(\?.*)?$/i.test(v) || /staticflickr\.com/.test(v));
  }
  function isPictureField(key, v) {
    return (IMAGE_KEYS.test(String(key)) && (typeof v === 'string' || v === null)) || looksLikePicture(v);
  }
  function isLong(key, v) {
    return typeof v === 'string' && (v.length > 90 || v.indexOf('\n') >= 0 || /^(summary|intro|short_intro|thesis|quote|text|problem|fix|approach|people|does|line|detail|note|about|result|availability)$/.test(String(key)));
  }

  /* --------------------------------------------------------------- pictures */

  var MEDIA = /^\/media\/([a-z0-9-]+)_(\d+)x(\d+)\.webp$/;
  /** A picture to show in the editor: pictures not synced yet come from the admin. */
  function previewOf(path) {
    if (!path) return '';
    var m = MEDIA.exec(path);
    if (m) {
      var width = Number(m[2]);
      var small = width > 480 ? m[1] + '_' + m[2] + 'x' + m[3] + '.w480.webp' : m[1] + '_' + m[2] + 'x' + m[3] + '.webp';
      return SELF + '?media=' + encodeURIComponent(small);
    }
    if (/^https?:\/\//.test(path)) return path;
    return '/' + path.replace(/^\/+/, '');
  }

  function slug(text) {
    return (
      String(text || 'picture')
        .toLowerCase()
        .replace(/\.[a-z0-9]+$/, '')
        .normalize('NFKD')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40) || 'picture'
    );
  }

  function encode(bitmap, width, height, quality) {
    var canvas;
    if (typeof OffscreenCanvas !== 'undefined') canvas = new OffscreenCanvas(width, height);
    else {
      canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
    }
    var ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, width, height);
    var made = canvas.convertToBlob
      ? canvas.convertToBlob({ type: 'image/webp', quality: quality })
      : new Promise(function (resolve) {
          canvas.toBlob(resolve, 'image/webp', quality);
        });
    return made.then(function (blob) {
      if (!blob || blob.type !== 'image/webp') throw new Error('This browser cannot make WebP pictures. Use Chrome, Edge or Firefox.');
      return blob;
    });
  }

  function hashOf(blob) {
    return blob.arrayBuffer().then(function (buffer) {
      return crypto.subtle.digest('SHA-256', buffer);
    }).then(function (digest) {
      return Array.from(new Uint8Array(digest)).slice(0, 4).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
    });
  }

  var MAX_SIDE = 2560;
  var MAX_BYTES = 1900000;

  /**
   * Makes a picture ready and sends it: the full picture and its smaller
   * copies. Resolves to its path on the site (/media/name_WxH.webp).
   */
  function preparePicture(blob, baseName, onStep) {
    onStep = onStep || function () {};
    onStep('Reading');
    return createImageBitmap(blob, { imageOrientation: 'from-image' })
      .catch(function () {
        return createImageBitmap(blob);
      })
      .then(function (bitmap) {
        var scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
        var W = Math.max(1, Math.round(bitmap.width * scale));
        var H = Math.max(1, Math.round(bitmap.height * scale));
        onStep('Making it small');
        // The full picture: lower the quality, then the size, until it fits.
        var tries = [[1, 0.86], [1, 0.76], [1, 0.66], [0.8, 0.72], [0.62, 0.72], [0.48, 0.7]];
        var attempt = function (i) {
          var w = Math.round(W * tries[i][0]);
          var h = Math.round(H * tries[i][0]);
          return encode(bitmap, w, h, tries[i][1]).then(function (full) {
            if (full.size > MAX_BYTES && i < tries.length - 1) return attempt(i + 1);
            if (full.size > MAX_BYTES) throw new Error('The picture stays too large even made small.');
            return { full: full, w: w, h: h };
          });
        };
        return attempt(0).then(function (made) {
          var copies = [480, 1200].filter(function (width) { return width < made.w; });
          return Promise.all(
            copies.map(function (width) {
              return encode(bitmap, width, Math.max(1, Math.round((made.h * width) / made.w)), 0.8);
            }),
          ).then(function (smaller) {
            if (bitmap.close) bitmap.close();
            return hashOf(made.full).then(function (hash) {
              var base = slug(baseName) + '-' + hash + '_' + made.w + 'x' + made.h;
              var body = new FormData();
              body.set('action', 'upload_media');
              body.set('csrf', CSRF);
              body.append('file', new File([made.full], base + '.webp', { type: 'image/webp' }));
              smaller.forEach(function (copy, i) {
                body.append('file', new File([copy], base + '.w' + copies[i] + '.webp', { type: 'image/webp' }));
              });
              onStep('Uploading');
              return fetch(SELF, { method: 'POST', body: body, credentials: 'same-origin' })
                .then(function (response) {
                  return response.json().then(function (answer) {
                    if (!response.ok) throw new Error(answer.error || 'The upload failed (' + response.status + ').');
                    return '/media/' + base + '.webp';
                  });
                });
            });
          });
        });
      });
  }

  /** A picture from elsewhere (Flickr...), fetched through the admin and made a picture of the site. */
  function bringOver(address, baseName, onStep) {
    onStep && onStep('Fetching');
    // Straight from its site first (Flickr allows that); through the admin where a site doesn't.
    // A site that says "too many requests" (429) is asked again, a little later each time.
    var tries = 0;
    var direct = function () {
      return fetch(address, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' }).then(function (response) {
        if (response.status === 429 && tries < 4) {
          tries++;
          onStep && onStep('Waiting for the other site');
          return new Promise(function (resolve) { setTimeout(resolve, 4000 * tries); }).then(direct);
        }
        if (!response.ok || !/^image\//.test(response.headers.get('Content-Type') || '')) throw new Error('direct ' + response.status);
        return response.blob();
      });
    };
    var viaAdmin = function () {
      return fetch(SELF + '?fetch=' + encodeURIComponent(address), { credentials: 'same-origin' }).then(function (response) {
        if (!response.ok) return response.text().then(function (why) { throw new Error(why || 'Could not fetch the picture.'); });
        return response.blob();
      });
    };
    return direct().catch(viaAdmin).then(function (blob) {
      return preparePicture(blob, baseName, onStep);
    });
  }

  /* ----------------------------------------------------------- the form */

  function get(path) {
    var v = value;
    for (var i = 0; i < path.length; i++) {
      if (v === null || v === undefined) return undefined;
      v = v[path[i]];
    }
    return v;
  }
  function set(path, v) {
    if (!path.length) {
      value = v;
    } else {
      var parent = get(path.slice(0, -1));
      parent[path[path.length - 1]] = v;
    }
    changed();
  }

  /** An empty item shaped like an existing one: words cleared, switches off, lists empty. */
  function blankFrom(v) {
    if (Array.isArray(v)) return [];
    if (v && typeof v === 'object') {
      var out = {};
      Object.keys(v).forEach(function (k) {
        out[k] = blankFrom(v[k]);
      });
      return out;
    }
    if (typeof v === 'number') return 0;
    if (typeof v === 'boolean') return false;
    if (v === null) return null;
    return '';
  }

  /** A short name for a card: its name, title or the like, and a second line. */
  function titleOf(item, index) {
    if (typeof item === 'string') return { title: item || 'Empty', sub: '' };
    if (!item || typeof item !== 'object') return { title: String(item), sub: '' };
    var title = item.name || item.title || item.org || item.school || item.label || item.channel || item.slug || item.id || item.part || item.value;
    if (title === undefined && item.src) title = item.caption || item.src.split('/').pop();
    var sub = item.role || item.tagline || item.medium || item.degree || item.line || item.relation || item.group || '';
    if (item.period && item.period.start) sub = (sub ? sub + ' · ' : '') + item.period.start + (item.period.end ? '–' + item.period.end : '–now');
    if (item.value !== undefined && item.label) {
      title = item.value + (item.suffix || '');
      sub = item.label;
    }
    return { title: title === undefined || title === '' ? 'Item ' + (index + 1) : String(title), sub: String(sub).slice(0, 110) };
  }

  /** Renders the editor for the value at $path into a fresh element. */
  function field(path, key, v) {
    var hint = hintFor(path);
    var label = hint.label || nameOf(key);

    if (hint.kind === 'toggle' || typeof v === 'boolean') return toggleField(path, label, v, hint);
    if (hint.kind === 'choice') return choiceField(path, label, v, DATA[hint.from] || []);
    if (hint.kind === 'map' && v && typeof v === 'object' && !Array.isArray(v)) return mapField(path, label, v);
    if (hint.kind === 'tags' && Array.isArray(v)) return tagsField(path, label, v, DATA[hint.from]);
    if (typeof v === 'number') return numberField(path, label, v);
    if (Array.isArray(v)) {
      if (IMAGE_KEYS.test(String(key)) || (v.length && v.every(function (x) { return looksLikePicture(typeof x === 'string' ? x : x && x.src); }))) return picturesField(path, label, v);
      if (!v.length || v.every(function (x) { return typeof x === 'string'; })) {
        var longList = v.some(function (x) { return x.length > 60; }) || /^(about|points|principles|features|results|paragraphs|summary|bullets|experience)$/.test(String(key));
        return longList ? linesField(path, label, v) : tagsField(path, label, v);
      }
      return cardsField(path, label, v);
    }
    if (v && typeof v === 'object') return groupField(path, label, v);
    if (isPictureField(key, v)) {
      if (hint.hiddenWhenMedia && MEDIA.test(String(get(path.slice(0, -1).concat(hint.hiddenWhenMedia)) || ''))) return null;
      return pictureField(path, label, v);
    }
    return textField(path, label, v, isLong(key, v) || hint.kind === 'long', hint);
  }

  function wrap(label, control, help, wide) {
    return el('label', { class: 'cms-field' + (wide ? ' is-wide' : '') }, [el('span', { class: 'cms-label', text: label }), control, help ? el('small', { class: 'cms-help', text: help }) : null]);
  }

  function grow(area) {
    area.style.height = 'auto';
    area.style.height = Math.min(area.scrollHeight + 2, 560) + 'px';
  }

  function textField(path, label, v, long, hint) {
    var wasNull = v === null;
    var input;
    var onInput = function () {
      set(path, input.value === '' && wasNull ? null : input.value);
      if (long) grow(input);
    };
    if (long) {
      input = el('textarea', { rows: 3, spellcheck: 'true', placeholder: hint.placeholder, oninput: onInput });
      input.value = v === null || v === undefined ? '' : v;
      requestAnimationFrame(function () { grow(input); });
    } else {
      var type = /^(url|live|source|download|video|website|github|linkedin|facebook|youtube.*|leetcode|codeforces|beecrowd)$/.test(String(path[path.length - 1])) ? 'url' : /email/.test(String(path[path.length - 1])) ? 'email' : 'text';
      input = el('input', { type: type, placeholder: hint.placeholder || (wasNull ? 'empty' : ''), oninput: onInput });
      input.value = v === null || v === undefined ? '' : v;
    }
    return wrap(label, input, hint.help, long);
  }

  function numberField(path, label, v) {
    var input = el('input', { type: 'number', step: 'any', oninput: function () { set(path, input.value === '' ? 0 : Number(input.value)); } });
    input.value = v;
    return wrap(label, input);
  }

  function choiceField(path, label, v, options) {
    var select = el('select', { onchange: function () { set(path, select.value); } });
    var list = options.indexOf(v) >= 0 || !v ? options : [v].concat(options);
    list.forEach(function (o) {
      select.appendChild(el('option', { value: o, text: o }));
    });
    select.value = v;
    return wrap(label, select);
  }

  function toggleField(path, label, v, hint) {
    var input = el('input', { type: 'checkbox', role: 'switch' });
    input.checked = !!v;
    input.addEventListener('change', function () {
      // Home shows at most 8 recommendations.
      if (DATA.section === 'testimonials' && path[path.length - 1] === 'featured' && input.checked) {
        var shown = value.filter(function (t) { return t && t.featured; }).length;
        if (shown >= 8) {
          input.checked = false;
          say('Home shows 8 recommendations at most: turn one off first.', 'error');
          return;
        }
      }
      set(path, input.checked);
      if (DATA.section === 'testimonials') countShown();
    });
    return el('label', { class: 'cms-toggle' }, [input, el('span', { class: 'cms-switch', 'aria-hidden': 'true' }), el('span', { text: label }), hint && hint.help ? el('small', { class: 'cms-help', text: hint.help }) : null]);
  }

  function groupField(path, label, v) {
    var body = el('div', { class: 'cms-grid' });
    Object.keys(v).forEach(function (k) {
      var node = field(path.concat(k), k, v[k]);
      if (node) body.appendChild(node);
    });
    return el('fieldset', { class: 'cms-group is-wide' }, [el('legend', { text: label }), body]);
  }

  /** A list of short words: tags you add with Enter and remove with ×; suggestions where there are known ones. */
  function tagsField(path, label, list, suggestions) {
    var box = el('div', { class: 'cms-tags' });
    var input = el('input', { type: 'text', placeholder: 'Add, then Enter', list: suggestions ? 'cms-suggest-' + path.join('-') : null });
    var render = function () {
      box.querySelectorAll('.cms-tag').forEach(function (t) { t.remove(); });
      get(path).forEach(function (word, i) {
        var tag = el('span', { class: 'cms-tag', draggable: 'true' }, [
          el('span', { text: word }),
          el('button', { type: 'button', 'aria-label': 'Remove ' + word, onclick: function () {
            var current = get(path);
            current.splice(i, 1);
            set(path, current);
            render();
          } }, ['×']),
        ]);
        tag.addEventListener('dragstart', function (event) {
          event.dataTransfer.setData('text/cms-tag', String(i));
        });
        tag.addEventListener('dragover', function (event) { event.preventDefault(); });
        tag.addEventListener('drop', function (event) {
          event.preventDefault();
          var from = Number(event.dataTransfer.getData('text/cms-tag'));
          if (isNaN(from) || from === i) return;
          var current = get(path);
          var moved = current.splice(from, 1)[0];
          current.splice(i, 0, moved);
          set(path, current);
          render();
        });
        box.insertBefore(tag, input);
      });
    };
    var add = function () {
      var words = input.value.split(/\s*[,\n]\s*/).map(function (w) { return w.trim(); }).filter(Boolean);
      if (!words.length) return;
      set(path, get(path).concat(words));
      input.value = '';
      render();
    };
    input.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' || event.key === ',') {
        event.preventDefault();
        add();
      } else if (event.key === 'Backspace' && !input.value && get(path).length) {
        var current = get(path);
        current.pop();
        set(path, current);
        render();
      }
    });
    input.addEventListener('blur', add);
    box.appendChild(input);
    render();
    var datalist = suggestions ? el('datalist', { id: 'cms-suggest-' + path.join('-') }, suggestions.map(function (s) { return el('option', { value: s }); })) : null;
    return el('div', { class: 'cms-field is-wide' }, [el('span', { class: 'cms-label', text: label }), box, datalist, el('small', { class: 'cms-help', text: 'Enter or a comma adds one; drag a tag to move it.' })]);
  }

  /** A list of sentences or paragraphs: one box each, with move and remove. */
  function linesField(path, label, list) {
    var box = el('div', { class: 'cms-lines' });
    var render = function () {
      box.innerHTML = '';
      get(path).forEach(function (line, i) {
        var area = el('textarea', { rows: 2, oninput: function () {
          var current = get(path);
          current[i] = area.value;
          set(path, current);
          grow(area);
        } });
        area.value = line;
        requestAnimationFrame(function () { grow(area); });
        var move = function (by) {
          var current = get(path);
          var to = i + by;
          if (to < 0 || to >= current.length) return;
          var moved = current.splice(i, 1)[0];
          current.splice(to, 0, moved);
          set(path, current);
          render();
        };
        box.appendChild(
          el('div', { class: 'cms-line' }, [
            area,
            el('div', { class: 'cms-line-tools' }, [
              iconButton('up', 'Move up', function () { move(-1); }),
              iconButton('down', 'Move down', function () { move(1); }),
              iconButton('trash', 'Remove', function () {
                var current = get(path);
                current.splice(i, 1);
                set(path, current);
                render();
              }, 'is-danger'),
            ]),
          ]),
        );
      });
      box.appendChild(
        el('button', { type: 'button', class: 'button small cms-add', onclick: function () {
          set(path, get(path).concat(['']));
          render();
          var areas = box.querySelectorAll('textarea');
          areas[areas.length - 1].focus();
        } }, [icon('plus'), ' Add a line']),
      );
    };
    render();
    return el('div', { class: 'cms-field is-wide' }, [el('span', { class: 'cms-label', text: label }), box]);
  }

  /** Free-form pairs (a project's stack: layer → tools). */
  function mapField(path, label, map) {
    var box = el('div', { class: 'cms-map' });
    var render = function () {
      box.innerHTML = '';
      var current = get(path);
      Object.keys(current).forEach(function (key) {
        var name = el('input', { type: 'text', value: key, 'aria-label': 'Name' });
        name.value = key;
        name.addEventListener('change', function () {
          var next = {};
          Object.keys(current).forEach(function (k) {
            next[k === key ? name.value || key : k] = current[k];
          });
          set(path, next);
          render();
        });
        var values = current[key];
        var inner = Array.isArray(values) ? tagsField(path.concat(key), 'Tools', values) : field(path.concat(key), key, values);
        box.appendChild(
          el('div', { class: 'cms-map-row' }, [
            el('div', { class: 'cms-map-key' }, [name, iconButton('trash', 'Remove ' + key, function () {
              var next = get(path);
              delete next[key];
              set(path, next);
              render();
            }, 'is-danger')]),
            inner,
          ]),
        );
      });
      box.appendChild(
        el('button', { type: 'button', class: 'button small cms-add', onclick: function () {
          var next = get(path);
          var key = 'New';
          var n = 2;
          while (next[key] !== undefined) key = 'New ' + n++;
          next[key] = [];
          set(path, next);
          render();
        } }, [icon('plus'), ' Add a row']),
      );
    };
    render();
    return el('div', { class: 'cms-field is-wide' }, [el('span', { class: 'cms-label', text: label }), box]);
  }

  /** A picture: what it looks like, where it is, and Upload / Copy onto the site / Remove. */
  function pictureField(path, label, v) {
    var preview = el('div', { class: 'cms-pic-view' });
    var where = el('code', { class: 'cms-pic-path' });
    var state = el('span', { class: 'cms-pic-state' });
    var file = el('input', { type: 'file', accept: 'image/*', hidden: true });
    var external = function () { return /^https?:\/\//.test(String(get(path) || '')); };
    var bring = el('button', { type: 'button', class: 'button small', title: 'Make this picture a file of the site: smaller copies, no dependence on another site' }, [icon('cloud'), ' Copy onto the site']);
    var render = function () {
      var current = get(path);
      preview.innerHTML = '';
      if (current) {
        var img = el('img', { src: previewOf(current), alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
        img.addEventListener('error', function () {
          preview.innerHTML = '';
          preview.appendChild(el('span', { class: 'cms-pic-empty' }, [icon('image', 22), ' Not found']));
        });
        preview.appendChild(img);
      } else preview.appendChild(el('span', { class: 'cms-pic-empty' }, [icon('image', 22), ' No picture']));
      where.textContent = current || 'none';
      bring.hidden = !external();
      state.textContent = MEDIA.test(String(current || '')) ? 'Ready: small copies made, goes live with Sync live' : external() ? 'From another site: copy it onto this one for small, fast copies' : current ? 'A file of the site' : '';
    };
    var busy = function (on, text) {
      preview.classList.toggle('is-busy', on);
      state.textContent = on ? text : state.textContent;
    };
    var useNew = function (made) {
      set(path, made);
      // An artwork: its small picture follows its picture.
      if (DATA.section === 'art' && path[path.length - 1] === 'image') {
        var m = MEDIA.exec(made);
        var item = get(path.slice(0, -1));
        if (m && item && 'thumb' in item) item.thumb = Number(m[2]) > 480 ? made.replace(/\.webp$/, '.w480.webp') : made;
      }
      render();
      say('Picture ready. Save, then Sync live to put it on the site.', 'ok');
    };
    var take = function (blob, name) {
      busy(true, 'Working…');
      preparePicture(blob, name || label, function (step) { busy(true, step + '…'); })
        .then(useNew)
        .catch(function (error) { say(error.message, 'error'); })
        .then(function () { busy(false); render(); });
    };
    file.addEventListener('change', function () {
      if (file.files[0]) take(file.files[0], file.files[0].name);
      file.value = '';
    });
    bring.addEventListener('click', function () {
      busy(true, 'Fetching…');
      var item = get(path.slice(0, -1));
      bringOver(get(path), (item && (item.title || item.name || item.caption)) || label, function (step) { busy(true, step + '…'); })
        .then(useNew)
        .catch(function (error) { say(error.message, 'error'); })
        .then(function () { busy(false); render(); });
    });
    var drop = el('div', { class: 'cms-pic' }, [
      preview,
      el('div', { class: 'cms-pic-side' }, [
        where,
        state,
        el('div', { class: 'cms-pic-tools' }, [
          el('button', { type: 'button', class: 'button small', onclick: function () { file.click(); } }, [icon('upload'), ' Upload']),
          bring,
          el('button', { type: 'button', class: 'button small is-danger', onclick: function () { set(path, ''); render(); } }, [icon('x'), ' Remove']),
        ]),
        el('small', { class: 'cms-help', text: 'Or drop a picture here. It is made small for pages; the full size opens in the viewer.' }),
      ]),
      file,
    ]);
    ['dragenter', 'dragover'].forEach(function (type) {
      drop.addEventListener(type, function (event) {
        if (!event.dataTransfer || Array.prototype.indexOf.call(event.dataTransfer.types, 'Files') < 0) return;
        event.preventDefault();
        drop.classList.add('is-over');
      });
    });
    ['dragleave', 'drop'].forEach(function (type) {
      drop.addEventListener(type, function () { drop.classList.remove('is-over'); });
    });
    drop.addEventListener('drop', function (event) {
      var f = event.dataTransfer && event.dataTransfer.files[0];
      if (!f) return;
      event.preventDefault();
      if (!/^image\//.test(f.type)) return say('That is not a picture.', 'error');
      take(f, f.name);
    });
    render();
    return el('div', { class: 'cms-field is-wide' }, [el('span', { class: 'cms-label', text: label }), drop]);
  }

  /** A list of pictures (screenshots): a grid with captions, add several at once, drag to order. */
  function picturesField(path, label, list) {
    var grid = el('div', { class: 'cms-pics' });
    var file = el('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true });
    var srcOf = function (x) { return typeof x === 'string' ? x : x && x.src; };
    var render = function () {
      grid.innerHTML = '';
      get(path).forEach(function (item, i) {
        var caption = el('input', { type: 'text', placeholder: 'Caption (optional)' });
        caption.value = typeof item === 'object' && item ? item.caption || '' : '';
        caption.addEventListener('input', function () {
          var current = get(path);
          var src = srcOf(current[i]);
          current[i] = caption.value ? { src: src, caption: caption.value } : src;
          set(path, current);
        });
        var tile = el('figure', { class: 'cms-pic-tile', draggable: 'true' }, [
          el('img', { src: previewOf(srcOf(item)), alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }),
          el('div', { class: 'cms-pic-tile-tools' }, [
            i === 0 ? el('span', { class: 'cms-badge', text: 'Leads' }) : null,
            /^https?:\/\//.test(srcOf(item)) ? iconButton('cloud', 'Copy onto the site', function () {
              tile.classList.add('is-busy');
              bringOver(srcOf(item), caption.value || label + ' ' + (i + 1))
                .then(function (made) {
                  var current = get(path);
                  current[i] = typeof current[i] === 'object' && current[i] ? { src: made, caption: current[i].caption } : made;
                  set(path, current);
                  render();
                })
                .catch(function (error) { say(error.message, 'error'); tile.classList.remove('is-busy'); });
            }) : null,
            iconButton('trash', 'Remove', function () {
              var current = get(path);
              current.splice(i, 1);
              set(path, current);
              render();
            }, 'is-danger'),
          ]),
          caption,
        ]);
        tile.addEventListener('dragstart', function (event) { event.dataTransfer.setData('text/cms-pic', String(i)); });
        tile.addEventListener('dragover', function (event) { event.preventDefault(); });
        tile.addEventListener('drop', function (event) {
          var from = Number(event.dataTransfer.getData('text/cms-pic'));
          if (event.dataTransfer.files.length || isNaN(from) || from === i) return;
          event.preventDefault();
          event.stopPropagation();
          var current = get(path);
          var moved = current.splice(from, 1)[0];
          current.splice(i, 0, moved);
          set(path, current);
          render();
        });
        grid.appendChild(tile);
      });
      grid.appendChild(
        el('button', { type: 'button', class: 'cms-pic-add', onclick: function () { file.click(); } }, [icon('plus', 22), el('span', { text: 'Add pictures' }), el('small', { text: 'or drop them here' })]),
      );
    };
    var add = function (files) {
      var queue = Array.prototype.filter.call(files, function (f) { return /^image\//.test(f.type); });
      if (!queue.length) return;
      var done = 0;
      say('Making ' + queue.length + ' picture' + (queue.length === 1 ? '' : 's') + ' ready…', 'busy');
      var next = function () {
        var f = queue.shift();
        if (!f) {
          say(done + ' picture' + (done === 1 ? '' : 's') + ' ready. Save, then Sync live.', 'ok');
          return;
        }
        preparePicture(f, f.name)
          .then(function (made) {
            done++;
            set(path, get(path).concat([made]));
            render();
          })
          .catch(function (error) { say(f.name + ': ' + error.message, 'error'); })
          .then(next);
      };
      next();
    };
    file.addEventListener('change', function () {
      add(file.files);
      file.value = '';
    });
    grid.addEventListener('dragover', function (event) {
      if (Array.prototype.indexOf.call(event.dataTransfer.types, 'Files') >= 0) event.preventDefault();
    });
    grid.addEventListener('drop', function (event) {
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      add(event.dataTransfer.files);
    });
    render();
    return el('div', { class: 'cms-field is-wide' }, [el('span', { class: 'cms-label', text: label }), grid, file, el('small', { class: 'cms-help', text: 'The first picture leads. Drag to reorder.' })]);
  }

  /** A list of things (projects, roles, recommendations): one card each, opened to edit. */
  function cardsField(path, label, list, top) {
    var box = el('div', { class: 'cms-cards' });
    var open = {};
    var filter = '';
    var render = function () {
      box.innerHTML = '';
      var current = get(path);
      current.forEach(function (item, i) {
        var t = titleOf(item, i);
        if (filter && (t.title + ' ' + t.sub + ' ' + JSON.stringify(item)).toLowerCase().indexOf(filter) < 0) return;
        var body = el('div', { class: 'cms-card-body' });
        var card = el('div', { class: 'cms-card' + (open[i] ? ' is-open' : ''), draggable: 'false' });
        var move = function (by) {
          var to = i + by;
          if (to < 0 || to >= current.length) return;
          var moved = current.splice(i, 1)[0];
          current.splice(to, 0, moved);
          var was = open[i];
          open[i] = open[to];
          open[to] = was;
          set(path, current);
          render();
        };
        var head = el('div', { class: 'cms-card-head' }, [
          el('span', { class: 'cms-grip', title: 'Drag to move', 'aria-hidden': 'true' }, [icon('grip')]),
          el('button', { type: 'button', class: 'cms-card-title', 'aria-expanded': open[i] ? 'true' : 'false', onclick: function () {
            open[i] = !open[i];
            render();
          } }, [
            el('b', { text: t.title }),
            t.sub ? el('small', { text: t.sub }) : null,
            item && item.featured === true && DATA.section === 'testimonials' ? el('span', { class: 'cms-badge', text: 'On Home' }) : null,
            item && item.featured === true && DATA.section === 'projects' ? el('span', { class: 'cms-badge', text: 'Featured' }) : null,
            icon('chevron'),
          ]),
          el('div', { class: 'cms-card-tools' }, [
            iconButton('up', 'Move up', function () { move(-1); }),
            iconButton('down', 'Move down', function () { move(1); }),
            iconButton('copy', 'Duplicate', function () {
              current.splice(i + 1, 0, clone(item));
              open = {};
              open[i + 1] = true;
              set(path, current);
              render();
            }),
            iconButton('trash', 'Remove', function () {
              var removed = current.splice(i, 1)[0];
              open = {};
              set(path, current);
              render();
              undo('Removed “' + t.title + '”.', function () {
                var again = get(path);
                again.splice(i, 0, removed);
                set(path, again);
                render();
              });
            }, 'is-danger'),
          ]),
        ]);
        // Drag a card by its grip to move it.
        var grip = head.firstChild;
        grip.addEventListener('mousedown', function () { card.draggable = true; });
        card.addEventListener('dragend', function () { card.draggable = false; card.classList.remove('is-dragging'); });
        card.addEventListener('dragstart', function (event) {
          event.dataTransfer.setData('text/cms-card', String(i));
          card.classList.add('is-dragging');
        });
        card.addEventListener('dragover', function (event) {
          if (Array.prototype.indexOf.call(event.dataTransfer.types, 'text/cms-card') >= 0) event.preventDefault();
        });
        card.addEventListener('drop', function (event) {
          var from = Number(event.dataTransfer.getData('text/cms-card'));
          if (isNaN(from) || from === i) return;
          event.preventDefault();
          var moved = current.splice(from, 1)[0];
          current.splice(i, 0, moved);
          open = {};
          set(path, current);
          render();
        });
        card.appendChild(head);
        if (open[i]) {
          if (item && typeof item === 'object') {
            var grid = el('div', { class: 'cms-grid' });
            Object.keys(item).forEach(function (k) {
              var node = field(path.concat(i, k), k, item[k]);
              if (node) grid.appendChild(node);
            });
            body.appendChild(grid);
          } else body.appendChild(field(path.concat(i), label, item));
          card.appendChild(body);
        }
        box.appendChild(card);
      });
    };
    var search = current0(path).length > 8
      ? el('input', { type: 'search', class: 'cms-search', placeholder: 'Find in ' + label.toLowerCase() + '…', oninput: function () {
          filter = search.value.trim().toLowerCase();
          render();
        } })
      : null;
    var addButton = el('button', { type: 'button', class: 'button cms-add', onclick: function () {
      var current = get(path);
      var fresh = current.length ? blankFrom(current[0]) : {};
      if (DATA.section === 'testimonials') fresh.featured = false;
      current.unshift(fresh);
      open = { 0: true };
      filter = '';
      if (search) search.value = '';
      set(path, current);
      render();
      box.querySelector('.cms-card input, .cms-card textarea') && box.querySelector('.cms-card input, .cms-card textarea').focus();
    } }, [icon('plus'), ' Add new']);
    var copyAll = hasExternalPictures(list)
      ? el('button', { type: 'button', class: 'button cms-bring-all', title: 'Copy every picture that is on another site onto this one, made small for pages' }, [icon('cloud'), ' Copy all pictures onto the site'])
      : null;
    if (copyAll) copyAll.addEventListener('click', function () { bringAll(path, copyAll, render); });
    render();
    return el('div', { class: 'cms-field is-wide' }, [
      top ? null : el('span', { class: 'cms-label', text: label }),
      el('div', { class: 'cms-cards-bar' }, [addButton, search, copyAll, DATA.section === 'testimonials' ? el('span', { class: 'cms-count', id: 'cms-shown' }) : null]),
      box,
    ]);
  }
  function current0(path) {
    return get(path) || [];
  }

  function hasExternalPictures(v) {
    return JSON.stringify(v).indexOf('staticflickr.com') >= 0 || /"https?:\/\/[^"]+\.(png|jpe?g|webp|gif)"/i.test(JSON.stringify(v));
  }

  /** Every picture on another site, in this list, made a file of the site, one after another. */
  function bringAll(path, button, render) {
    var jobs = [];
    var walk = function (v, at) {
      if (typeof v === 'string') {
        if (/^https?:\/\//.test(v) && looksLikePicture(v) && isPictureField(at[at.length - 1], v)) jobs.push(at);
      } else if (Array.isArray(v)) v.forEach(function (x, i) { walk(x, at.concat(i)); });
      else if (v && typeof v === 'object') Object.keys(v).forEach(function (k) { walk(v[k], at.concat(k)); });
    };
    walk(get(path), path);
    // An artwork's small picture is made from its picture, so only the picture is fetched.
    jobs = jobs.filter(function (at) { return !(DATA.section === 'art' && at[at.length - 1] === 'thumb'); });
    if (!jobs.length) return;
    button.disabled = true;
    var done = 0;
    var failed = 0;
    var next = function () {
      var at = jobs.shift();
      if (!at) {
        button.disabled = false;
        button.lastChild.textContent = ' Copy all pictures onto the site';
        say(done + ' picture' + (done === 1 ? '' : 's') + ' copied' + (failed ? ', ' + failed + ' could not be' : '') + '. Save, then Sync live.', failed ? 'error' : 'ok');
        render();
        return;
      }
      button.lastChild.textContent = ' Copying ' + (done + failed + 1) + ' of ' + (done + failed + jobs.length + 1) + '…';
      var owner = get(at.slice(0, -1));
      var name = (owner && !Array.isArray(owner) && (owner.title || owner.name || owner.caption)) || at.filter(function (p) { return typeof p === 'string'; }).pop();
      bringOver(get(at), name)
        .then(function (made) {
          set(at, made);
          if (DATA.section === 'art' && at[at.length - 1] === 'image' && owner && 'thumb' in owner) {
            var m = MEDIA.exec(made);
            owner.thumb = m && Number(m[2]) > 480 ? made.replace(/\.webp$/, '.w480.webp') : made;
          }
          done++;
        })
        .catch(function (error) {
          failed++;
          console.warn('Could not copy', get(at), error);
        })
        .then(function () {
          // A short pause between pictures, so the other site doesn't throttle.
          setTimeout(next, 600);
        });
    };
    next();
  }

  function countShown() {
    var box = document.getElementById('cms-shown');
    if (!box || !Array.isArray(value)) return;
    var n = value.filter(function (t) { return t && t.featured; }).length;
    box.textContent = 'On Home: ' + n + ' of 8';
    box.classList.toggle('is-full', n >= 8);
  }

  /* --------------------------------------------------- saving and status */

  var toastTimer = 0;
  function say(text, kind) {
    statusBox.textContent = text;
    statusBox.className = 'status ' + (kind || '');
    clearTimeout(toastTimer);
    if (kind === 'ok') toastTimer = setTimeout(function () { refreshStatus(); }, 6000);
  }
  function undo(text, restore) {
    statusBox.innerHTML = '';
    statusBox.className = 'status';
    statusBox.appendChild(document.createTextNode(text + ' '));
    statusBox.appendChild(el('button', { type: 'button', class: 'cms-undo', onclick: function () {
      restore();
      refreshStatus();
    } }, ['Undo']));
  }
  function dirty() {
    return JSON.stringify(jsonMode ? safeJson() : value) !== saved;
  }
  function safeJson() {
    try {
      return JSON.parse(document.getElementById('cms-json').value);
    } catch (e) {
      return undefined;
    }
  }
  function refreshStatus() {
    var changes = dirty();
    saveButton.disabled = !changes;
    if (changes) say('Unsaved changes', 'warn');
    else if (!statusBox.querySelector('button')) {
      statusBox.textContent = '';
      statusBox.className = 'status';
    }
  }
  function changed() {
    refreshStatus();
  }

  function save() {
    var next = jsonMode ? safeJson() : value;
    if (jsonMode && next === undefined) return say('That is not valid JSON yet.', 'error');
    saveButton.disabled = true;
    say('Saving…', 'busy');
    var body = new URLSearchParams();
    body.set('action', 'save_section');
    body.set('csrf', CSRF);
    body.set('section', DATA.section);
    body.set('json', JSON.stringify(next));
    body.set('ajax', '1');
    fetch(SELF + '?view=content&section=' + encodeURIComponent(DATA.section), { method: 'POST', body: body, credentials: 'same-origin' })
      .then(function (response) {
        return response.json().then(function (answer) {
          if (!response.ok) {
            var error = new Error(answer.error || 'Not saved (' + response.status + ').');
            error.problems = answer.problems;
            throw error;
          }
          return answer;
        });
      })
      .then(function (answer) {
        saved = JSON.stringify(next);
        if (jsonMode) value = clone(next);
        problemsBox.hidden = true;
        say('Saved. Press Sync live when you want the site to show it' + (answer.pictures ? ' (with ' + answer.pictures + ' new picture files)' : '') + '.', 'ok');
        saveButton.disabled = true;
        showSync();
      })
      .catch(function (error) {
        saveButton.disabled = false;
        say(error.message, 'error');
        if (error.problems && error.problems.length) {
          problemsBox.innerHTML = '';
          problemsBox.appendChild(el('b', { text: 'Not saved:' }));
          problemsBox.appendChild(el('ul', null, error.problems.map(function (p) { return el('li', { text: p }); })));
          problemsBox.hidden = false;
        }
      });
  }

  /** After a save, the side bar offers Sync live. */
  function showSync() {
    if (document.querySelector('.side-foot .sync')) return;
    var template = document.getElementById('cms-sync');
    var foot = document.querySelector('.side-foot');
    if (template && foot) foot.insertBefore(template.content.cloneNode(true), foot.firstChild);
  }

  saveButton.addEventListener('click', save);
  document.addEventListener('keydown', function (event) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault();
      if (!saveButton.disabled) save();
    }
  });
  window.addEventListener('beforeunload', function (event) {
    if (dirty()) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  // Sync live with unsaved changes would publish the older saved copy.
  document.addEventListener('submit', function (event) {
    if (event.target.closest && event.target.closest('.sync') && dirty()) {
      event.preventDefault();
      say('Save your changes first: Sync live publishes what is saved.', 'error');
    }
  });

  /* -------------------------------------------------------------- modes */

  function renderForm() {
    form.innerHTML = '';
    if (jsonMode) {
      var area = el('textarea', { id: 'cms-json', class: 'code', spellcheck: 'false', rows: 28, oninput: function () {
        refreshStatus();
        area.classList.toggle('is-bad', safeJson() === undefined);
      } });
      area.value = JSON.stringify(value, null, 2);
      form.appendChild(area);
      form.appendChild(el('p', { class: 'cms-help', text: 'The section as JSON. Keep its outer [ ] or { }. Back to the form to see it laid out.' }));
      return;
    }
    if (Array.isArray(value) && (value.length === 0 || typeof value[0] === 'object')) {
      form.appendChild(cardsField([], DATA.title, value, true));
      countShown();
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      var grid = el('div', { class: 'cms-grid' });
      Object.keys(value).forEach(function (k) {
        var node = field([k], k, value[k]);
        if (node) grid.appendChild(node);
      });
      form.appendChild(grid);
    } else {
      form.appendChild(field([], DATA.section, value) || el('p', { text: 'Nothing to edit here.' }));
    }
  }

  modeButton.addEventListener('click', function () {
    if (jsonMode) {
      var parsed = safeJson();
      if (parsed === undefined) return say('Fix the JSON first: it does not read yet.', 'error');
      value = parsed;
    }
    jsonMode = !jsonMode;
    modeButton.textContent = jsonMode ? 'Back to the form' : 'Edit as JSON';
    renderForm();
    refreshStatus();
  });

  renderForm();
  if (DATA.draft) refreshStatus();
})();
