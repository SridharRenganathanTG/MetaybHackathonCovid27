/**
 * Scripts evaluated inside the page, in an isolated world (see
 * isolated-evaluator.ts). They are plain ES5-compatible JavaScript strings so
 * that no transpiler helper leaks into the page and so that they can be
 * evaluated through CDP without Playwright's function serialisation.
 *
 * Rules for these scripts:
 *  - read-only: never click, focus, submit, scroll or mutate the DOM;
 *  - never read form control values (.value, textarea content, selected
 *    state), cookies, storage or hidden inputs;
 *  - every collection is bounded by the limits passed in.
 *
 * Everything returned is untrusted page data and is validated with Zod and
 * sanitised on the Node side.
 */

export interface ExtractionScriptLimits {
  maxNodes: number;
  maxTextLength: number;
  maxAnchors: number;
  maxSelectOptions: number;
  maxTableColumns: number;
  perKind: Record<string, number>;
}

/** Waits until the DOM has been quiet for `quietMs` or `maxMs` elapses. */
export const DOM_STABILITY_SCRIPT = String.raw`(function (opts) {
  return new Promise(function (resolve) {
    var start = Date.now();
    var last = start;
    var observer = new MutationObserver(function () { last = Date.now(); });
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    function tick() {
      var now = Date.now();
      var quiet = now - last >= opts.quietMs;
      if (quiet || now - start >= opts.maxMs) {
        observer.disconnect();
        resolve({ stable: quiet, waitedMs: now - start });
      } else {
        setTimeout(tick, 50);
      }
    }
    setTimeout(tick, 50);
  });
})`;

export const EXTRACTION_SCRIPT = String.raw`(function (opts) {
  "use strict";
  var limits = opts.perKind;
  var maxText = opts.maxTextLength;
  var TEST_ID_ATTRS = ["data-testid", "data-test-id", "data-test", "data-cy", "data-qa"];
  var NAME_FROM_CONTENT = { button: 1, link: 1, tab: 1, menuitem: 1, menuitemcheckbox: 1, menuitemradio: 1,
    heading: 1, option: 1, cell: 1, columnheader: 1, rowheader: 1, treeitem: 1, checkbox: 1, radio: 1,
    "switch": 1, tooltip: 1 };
  var FIELD_ROLES = { textbox: 1, searchbox: 1, checkbox: 1, radio: 1, "switch": 1, slider: 1, spinbutton: 1 };
  var SKIP_SUBTREE = { script: 1, style: 1, template: 1, noscript: 1, svg: 1, head: 1, math: 1 };
  var CAPTCHA_SRC = /(recaptcha|hcaptcha\.com|challenges\.cloudflare\.com|turnstile|arkoselabs|funcaptcha|captcha-delivery\.com|px-captcha|perimeterx)/i;

  var counts = {};
  var truncatedKinds = {};
  var elements = [];
  var refs = new Map();
  var anchors = [];
  var roleCounts = {};
  var challengeMarkers = {};
  var stats = { nodesScanned: 0, scanTruncated: false, shadowRoots: 0, iframes: 0, hiddenInputsOmitted: 0,
    hiddenElementsSkipped: 0, anchorsTruncated: false };

  function clean(value, max) {
    if (value === null || value === undefined) return "";
    var s = String(value).replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028\u2029\ufeff]/g, " ").replace(/\s+/g, " ").trim();
    var limit = max || maxText;
    return s.length > limit ? s.slice(0, limit) : s;
  }

  function attr(el, name) {
    var v = el.getAttribute(name);
    return v === null ? null : v;
  }

  function isVisible(el) {
    try {
      if (typeof el.checkVisibility === "function" &&
          !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      var r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    } catch (e) { return false; }
  }

  function inputType(el) {
    return (attr(el, "type") || "text").toLowerCase();
  }

  function implicitRole(el) {
    var tag = el.localName;
    switch (tag) {
      case "a": case "area": return el.hasAttribute("href") ? "link" : null;
      case "button": case "summary": return "button";
      case "input": {
        var t = inputType(el);
        if (t === "button" || t === "submit" || t === "reset" || t === "image") return "button";
        if (t === "checkbox") return "checkbox";
        if (t === "radio") return "radio";
        if (t === "range") return "slider";
        if (t === "number") return "spinbutton";
        if (t === "search") return el.hasAttribute("list") ? "combobox" : "searchbox";
        if (t === "text" || t === "email" || t === "tel" || t === "url") return el.hasAttribute("list") ? "combobox" : "textbox";
        return null;
      }
      case "select": return (el.hasAttribute("multiple") || Number(attr(el, "size")) > 1) ? "listbox" : "combobox";
      case "textarea": return "textbox";
      case "nav": return "navigation";
      case "h1": case "h2": case "h3": case "h4": case "h5": case "h6": return "heading";
      case "table": return "table";
      case "dialog": return "dialog";
      case "form": return "form";
      case "main": return "main";
      case "aside": return "complementary";
      case "header": return el.closest("article,aside,main,nav,section") ? null : "banner";
      case "footer": return el.closest("article,aside,main,nav,section") ? null : "contentinfo";
      case "ul": case "ol": return "list";
      case "li": return "listitem";
      case "img": return attr(el, "alt") === "" ? "presentation" : "img";
      case "th": return attr(el, "scope") === "row" ? "rowheader" : "columnheader";
      case "td": return "cell";
      case "tr": return "row";
      case "option": return "option";
      case "progress": return "progressbar";
      case "fieldset": return "group";
      case "article": return "article";
      case "hr": return "separator";
      case "section": return (el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby")) ? "region" : null;
      default: return null;
    }
  }

  function getRole(el) {
    var explicit = attr(el, "role");
    if (explicit) {
      var first = explicit.trim().split(/\s+/)[0];
      if (first) return first.toLowerCase();
    }
    return implicitRole(el);
  }

  function rootOf(el) {
    var root = el.getRootNode();
    return root && typeof root.getElementById === "function" ? root : document;
  }

  function closestComposed(el, selector) {
    var node = el.parentElement || (el.parentNode && el.parentNode.host) || null;
    while (node) {
      if (node.matches && node.matches(selector)) return node;
      node = node.parentElement || (node.parentNode && node.parentNode.host) || null;
    }
    return null;
  }

  // Visible-ish text content excluding form control values and hidden subtrees.
  function contentText(root) {
    var parts = [];
    var length = 0;
    function walk(node, depth) {
      if (length > maxText * 2 || depth > 30) return;
      for (var child = node.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 3) {
          var text = child.nodeValue;
          if (text && text.trim()) { parts.push(text); length += text.length; }
        } else if (child.nodeType === 1) {
          var tag = child.localName;
          if (tag === "input" || tag === "textarea" || tag === "select" || tag === "script" || tag === "style" ||
              tag === "template" || tag === "noscript") continue;
          if (child.hidden || attr(child, "aria-hidden") === "true") continue;
          var label = attr(child, "aria-label");
          if (label && label.trim()) { parts.push(label); length += label.length; continue; }
          if (tag === "img") { var alt = attr(child, "alt"); if (alt) { parts.push(alt); length += alt.length; } continue; }
          if (tag === "svg") { var title = child.querySelector("title"); if (title) parts.push(title.textContent || ""); continue; }
          walk(child, depth + 1);
        }
      }
    }
    walk(root, 0);
    return clean(parts.join(" "));
  }

  function textFromIds(el, ids) {
    var root = rootOf(el);
    return ids.split(/\s+/).map(function (id) {
      if (!id) return "";
      var target = root.getElementById(id) || document.getElementById(id);
      return target ? (attr(target, "aria-label") || contentText(target)) : "";
    }).join(" ");
  }

  function accessibleName(el, role, isField) {
    var labelledBy = attr(el, "aria-labelledby");
    if (labelledBy) { var lb = clean(textFromIds(el, labelledBy)); if (lb) return { name: lb, source: "aria-labelledby" }; }
    var ariaLabel = attr(el, "aria-label");
    if (ariaLabel && ariaLabel.trim()) return { name: clean(ariaLabel), source: "aria-label" };
    var tag = el.localName;
    if (tag === "input") {
      var t = inputType(el);
      if (t === "button" || t === "submit" || t === "reset") {
        // The value attribute of a button-type input is its visible caption, not user data.
        var caption = attr(el, "value");
        if (caption && caption.trim()) return { name: clean(caption), source: "value" };
        return { name: t === "submit" ? "Submit" : (t === "reset" ? "Reset" : ""), source: "default" };
      }
      if (t === "image") { var imgAlt = attr(el, "alt"); if (imgAlt) return { name: clean(imgAlt), source: "alt" }; }
    }
    if (tag === "input" || tag === "select" || tag === "textarea" || tag === "meter" || tag === "progress") {
      var labels = el.labels;
      if (labels && labels.length) {
        var parts = [];
        for (var i = 0; i < labels.length; i++) parts.push(contentText(labels[i]));
        var joined = clean(parts.join(" "));
        if (joined) return { name: joined, source: "label" };
      }
    }
    if (tag === "img" || tag === "area") { var alt = attr(el, "alt"); if (alt) return { name: clean(alt), source: "alt" }; }
    if (tag === "fieldset") { var legend = el.querySelector("legend"); if (legend) { var lt = contentText(legend); if (lt) return { name: lt, source: "legend" }; } }
    if (tag === "table") { var cap = el.querySelector("caption"); if (cap) { var ct = contentText(cap); if (ct) return { name: ct, source: "caption" }; } }
    if (!isField && (NAME_FROM_CONTENT[role] || tag === "a" || tag === "button" || tag === "summary")) {
      var content = contentText(el);
      if (content) return { name: content, source: "content" };
    }
    var title = attr(el, "title");
    if (title && title.trim()) return { name: clean(title), source: "title" };
    if (isField) {
      var placeholder = attr(el, "placeholder") || attr(el, "aria-placeholder");
      if (placeholder && placeholder.trim()) return { name: clean(placeholder), source: "placeholder" };
    }
    return { name: "", source: "none" };
  }

  function classify(el, role) {
    var tag = el.localName;
    if (tag === "input") {
      var t = inputType(el);
      if (t === "hidden") return "hidden";
      if (t === "button" || t === "submit" || t === "reset" || t === "image") return "button";
      return "input";
    }
    if (tag === "textarea") return "input";
    if (tag === "select") return "select";
    if (tag === "form") return "form";
    switch (role) {
      case "link": return "link";
      case "button": return "button";
      case "combobox": case "listbox": return "select";
      case "tab": return "tab";
      case "tablist": return "tablist";
      case "dialog": case "alertdialog": return "dialog";
      case "table": case "grid": case "treegrid": return "table";
      case "heading": return "heading";
      case "navigation": return "navigation";
      case "menu": case "menubar": return "menu";
      case "menuitem": case "menuitemcheckbox": case "menuitemradio": return "menuitem";
      case "form": case "search": return "form";
      default: return FIELD_ROLES[role] ? "input" : null;
    }
  }

  function stableId(id) {
    return id.length <= 64 && /^[A-Za-z][\w-]*$/.test(id) && !/\d{3,}/.test(id) &&
      !/[0-9a-f]{8,}/i.test(id) &&
      !/^(ember|ext-gen|gwt-|mui-|radix-|headlessui-|react-aria|downshift-|rc-|cdk-|mat-|ng-|pr_id_|j_idt|yui_)/i.test(id);
  }

  function quote(value) {
    return '"' + value.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
  }

  function selectorCount(root, selector) {
    try { return root.querySelectorAll(selector).length; } catch (e) { return -1; }
  }

  function cssPath(el) {
    var parts = [];
    var current = el;
    var depth = 0;
    while (current && current.nodeType === 1 && depth < 6) {
      var tag = current.localName;
      if (tag === "html" || tag === "body") { parts.unshift(tag); break; }
      if (current !== el && current.id && stableId(current.id)) { parts.unshift("#" + CSS.escape(current.id)); break; }
      var part = CSS.escape(tag);
      var parent = current.parentElement;
      if (parent) {
        var same = 0;
        var index = 0;
        for (var sibling = parent.firstElementChild; sibling; sibling = sibling.nextElementSibling) {
          if (sibling.localName === tag) { same++; if (sibling === current) index = same; }
        }
        if (same > 1) part += ":nth-of-type(" + index + ")";
      }
      parts.unshift(part);
      current = parent;
      depth++;
    }
    return parts.join(" > ");
  }

  function testIdOf(el) {
    for (var i = 0; i < TEST_ID_ATTRS.length; i++) {
      var v = attr(el, TEST_ID_ATTRS[i]);
      if (v && v.trim()) return { attribute: TEST_ID_ATTRS[i], value: clean(v, 120) };
    }
    return null;
  }

  function buildLocators(el, item) {
    var out = [];
    var root = rootOf(el);
    var selector;
    if (item.testId && item.testId.value.length <= 100) {
      selector = "[" + item.testId.attribute + "=" + quote(item.testId.value) + "]";
      out.push({ strategy: "testId", value: item.testId.value, selector: selector, count: selectorCount(root, selector) });
    }
    if (item.role && item.name && item.name.length <= 100) out.push({ strategy: "role", value: item.name, role: item.role });
    var isField = item.kind === "input" || item.kind === "select";
    if (isField && item.nameSource === "label") out.push({ strategy: "label", value: item.name });
    if (item.placeholder) out.push({ strategy: "placeholder", value: item.placeholder });
    if (!isField && item.nameSource === "content" && item.name.length <= 80 &&
        (item.kind === "link" || item.kind === "button" || item.kind === "tab" || item.kind === "menuitem")) {
      out.push({ strategy: "text", value: item.name });
    }
    if (el.id && stableId(el.id)) {
      selector = "#" + CSS.escape(el.id);
      out.push({ strategy: "css", value: selector, selector: selector, count: selectorCount(root, selector) });
    }
    var nameAttr = attr(el, "name");
    if (nameAttr && isField && nameAttr.length <= 100 && (el.localName === "input" || el.localName === "select" || el.localName === "textarea")) {
      selector = el.localName + "[name=" + quote(nameAttr) + "]";
      out.push({ strategy: "css", value: selector, selector: selector, count: selectorCount(root, selector) });
    }
    if (item.kind === "link" && item.hrefAttribute && item.hrefAttribute.length <= 200 && !/^\s*javascript:/i.test(item.hrefAttribute)) {
      selector = el.localName + "[href=" + quote(item.hrefAttribute) + "]";
      out.push({ strategy: "css", value: selector, selector: selector, count: selectorCount(root, selector) });
    }
    var path = cssPath(el);
    if (path) out.push({ strategy: "cssPath", value: path, selector: path, count: selectorCount(root, path) });
    return out;
  }

  function containerRef(el, selector) {
    var container = closestComposed(el, selector);
    return container && refs.has(container) ? refs.get(container) : null;
  }

  function resolveUrl(raw) {
    if (raw === null) return null;
    try { return new URL(raw, document.baseURI).href; } catch (e) { return null; }
  }

  function isDisabled(el) {
    try { return el.matches(":disabled") || attr(el, "aria-disabled") === "true"; } catch (e) { return false; }
  }

  function headerCells(table) {
    var cells = table.querySelectorAll("th, [role=columnheader]");
    var row = null;
    var out = [];
    for (var i = 0; i < cells.length && out.length < opts.maxTableColumns; i++) {
      var cell = cells[i];
      if (cell.closest("table, [role=table], [role=grid], [role=treegrid]") !== table) continue;
      if (attr(cell, "scope") === "row") continue;
      var cellRow = cell.closest("tr, [role=row]");
      if (row === null) row = cellRow;
      if (cellRow !== row) break;
      out.push(contentText(cell));
    }
    return out;
  }

  function rowCount(table) {
    var rows = table.querySelectorAll("tr, [role=row]");
    var count = 0;
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].closest("table, [role=table], [role=grid], [role=treegrid]") === table) count++;
    }
    return count;
  }

  function selectOptions(el) {
    var options = [];
    var total = 0;
    var nodes;
    if (el.localName === "select") {
      nodes = el.querySelectorAll("option");
    } else {
      var owner = el;
      var controls = attr(el, "aria-controls") || attr(el, "aria-owns");
      if (controls) { var target = rootOf(el).getElementById(controls.split(/\s+/)[0]); if (target) owner = target; }
      nodes = owner.querySelectorAll("[role=option]");
    }
    total = nodes.length;
    for (var i = 0; i < nodes.length && options.length < opts.maxSelectOptions; i++) {
      var option = nodes[i];
      options.push({ label: clean(attr(option, "label") || contentText(option), 120), disabled: isDisabled(option) });
    }
    return { options: options, optionCount: total };
  }

  function record(el, kind, role, visible) {
    var limit = limits[kind];
    if (limit !== undefined && (counts[kind] || 0) >= limit) { truncatedKinds[kind] = true; return null; }
    counts[kind] = (counts[kind] || 0) + 1;
    var isField = kind === "input" || kind === "select";
    var name = accessibleName(el, role, isField);
    var tag = el.localName;
    var item = {
      ref: elements.length, kind: kind, tag: tag, role: role, name: name.name, nameSource: name.source,
      visible: visible, disabled: isDisabled(el), inShadowDom: rootOf(el) !== document,
      testId: testIdOf(el), placeholder: clean(attr(el, "placeholder"), 120) || null,
      nameAttribute: (isField && attr(el, "name")) ? clean(attr(el, "name"), 120) : null,
      locators: [], formRef: null, containerRef: null
    };
    if (kind === "link") {
      item.hrefAttribute = attr(el, "href");
      item.href = resolveUrl(item.hrefAttribute);
      item.opensNewWindow = attr(el, "target") === "_blank";
      item.download = el.hasAttribute("download");
    } else if (kind === "heading") {
      var level = /^h[1-6]$/.test(tag) ? Number(tag.charAt(1)) : Number(attr(el, "aria-level") || 2);
      item.level = level >= 1 && level <= 6 ? level : 2;
    } else if (kind === "input") {
      item.inputType = tag === "textarea" ? "textarea" : (tag === "input" ? inputType(el) : "aria-" + role);
      item.required = el.hasAttribute("required") || attr(el, "aria-required") === "true";
      item.readOnly = el.hasAttribute("readonly") || attr(el, "aria-readonly") === "true";
      item.autocomplete = clean(attr(el, "autocomplete"), 60) || null;
    } else if (kind === "select") {
      var collected = selectOptions(el);
      item.options = collected.options;
      item.optionCount = collected.optionCount;
      item.multiple = el.hasAttribute("multiple") || attr(el, "aria-multiselectable") === "true";
      item.required = el.hasAttribute("required") || attr(el, "aria-required") === "true";
    } else if (kind === "tab") {
      item.selected = attr(el, "aria-selected") === "true";
      item.controls = clean(attr(el, "aria-controls"), 120) || null;
    } else if (kind === "tablist") {
      item.orientation = attr(el, "aria-orientation") === "vertical" ? "vertical" : "horizontal";
    } else if (kind === "dialog") {
      item.open = tag === "dialog" ? el.hasAttribute("open") : visible;
      var modal = attr(el, "aria-modal") === "true";
      try { modal = modal || (tag === "dialog" && el.matches(":modal")); } catch (e) { /* :modal unsupported */ }
      item.modal = modal;
    } else if (kind === "table") {
      item.columns = headerCells(el);
      item.rowCount = rowCount(el);
    } else if (kind === "form") {
      var method = (attr(el, "method") || "get").toLowerCase();
      item.method = method === "post" || method === "dialog" ? method : "get";
      item.action = tag === "form" ? resolveUrl(attr(el, "action") || "") : null;
    }

    if (kind === "button" || kind === "menuitem" || kind === "link") {
      var expanded = attr(el, "aria-expanded");
      item.expanded = expanded === "true" ? true : (expanded === "false" ? false : null);
      var popup = attr(el, "aria-haspopup");
      item.hasPopup = popup && popup !== "false" ? clean(popup, 20) : null;
      if (kind !== "link") item.controls = clean(attr(el, "aria-controls"), 120) || null;
      if (tag === "summary") {
        var details = el.parentElement;
        item.detailsOpen = !!(details && details.localName === "details" && details.hasAttribute("open"));
      }
      if (tag === "button") item.buttonType = (attr(el, "type") || "submit").toLowerCase();
      else if (tag === "input") item.buttonType = inputType(el);
    }

    if (isField || kind === "button" || kind === "tab" || kind === "menuitem") {
      var form = (el.form && el.form.localName === "form") ? el.form : closestComposed(el, "form,[role=form],[role=search]");
      item.formRef = form && refs.has(form) ? refs.get(form) : null;
    }
    if (kind === "tab") item.containerRef = containerRef(el, "[role=tablist]");
    else if (kind === "menuitem") item.containerRef = containerRef(el, "[role=menu],[role=menubar],nav,[role=navigation]");
    else if (kind === "link" || kind === "button") item.containerRef = containerRef(el, "nav,[role=navigation],[role=menu],[role=menubar]");

    item.locators = buildLocators(el, item);
    delete item.hrefAttribute;
    elements.push(item);
    refs.set(el, item.ref);
    return item.ref;
  }

  function detectChallenge(el, tag) {
    if (tag === "iframe" || tag === "frame") {
      var src = attr(el, "src") || "";
      if (CAPTCHA_SRC.test(src)) challengeMarkers["captcha-iframe"] = true;
    }
    if (el.hasAttribute("data-sitekey")) challengeMarkers["captcha-sitekey"] = true;
    var cls = typeof el.className === "string" ? el.className : "";
    if (/(^|\s)(g-recaptcha|h-captcha|cf-turnstile)(\s|$)/.test(cls)) challengeMarkers["captcha-widget"] = true;
    var id = el.id;
    if (id === "challenge-form" || id === "challenge-running" || id === "cf-challenge-running" || id === "px-captcha") {
      challengeMarkers["bot-challenge"] = true;
    }
  }

  var OPTIONAL_VISIBILITY = { navigation: 1, menu: 1, dialog: 1, form: 1, table: 1, tablist: 1 };
  var KEEP_HIDDEN_IN_NAV = { link: 1, menuitem: 1, button: 1, tab: 1 };

  function visit(el) {
    var tag = el.localName;
    if (tag === "iframe" || tag === "frame") stats.iframes++;
    detectChallenge(el, tag);

    var role = getRole(el);
    var visible = null;
    if (role) {
      visible = isVisible(el);
      if (visible) roleCounts[role] = (roleCounts[role] || 0) + 1;
    }
    var kind = classify(el, role);
    var isAnchor = (tag === "a" || tag === "area") && el.hasAttribute("href");
    var ref = null;

    if (kind === "hidden") { stats.hiddenInputsOmitted++; return; }
    if (kind) {
      if (visible === null) visible = isVisible(el);
      var keep = visible || OPTIONAL_VISIBILITY[kind] ||
        (KEEP_HIDDEN_IN_NAV[kind] && closestComposed(el, "nav,[role=navigation],[role=menu],[role=menubar],[role=tablist]"));
      if (keep) ref = record(el, kind, role, visible);
      else stats.hiddenElementsSkipped++;
    }

    if (isAnchor) {
      if (anchors.length >= opts.maxAnchors) { stats.anchorsTruncated = true; return; }
      if (visible === null) visible = isVisible(el);
      var name = ref !== null ? elements[ref].name : accessibleName(el, "link", false).name;
      anchors.push({
        ref: ref,
        href: resolveUrl(attr(el, "href")),
        name: name,
        visible: visible,
        inNavigation: !!closestComposed(el, "nav,[role=navigation],[role=menu],[role=menubar]"),
        download: el.hasAttribute("download")
      });
    }
  }

  // Iterative pre-order traversal of the light DOM plus open shadow roots.
  var stack = document.documentElement ? [document.documentElement] : [];
  while (stack.length) {
    var node = stack.pop();
    stats.nodesScanned++;
    if (stats.nodesScanned > opts.maxNodes) { stats.scanTruncated = true; break; }
    visit(node);
    if (SKIP_SUBTREE[node.localName]) continue;
    // Push children last-to-first so they are popped in document order.
    for (var child = node.lastElementChild; child; child = child.previousElementSibling) {
      stack.push(child);
    }
    if (node.shadowRoot) {
      stats.shadowRoots++;
      for (var shadowChild = node.shadowRoot.lastElementChild; shadowChild; shadowChild = shadowChild.previousElementSibling) {
        stack.push(shadowChild);
      }
    }
  }

  var description = document.querySelector('meta[name="description" i]') ||
    document.querySelector('meta[property="og:description" i]');
  var bodyText = document.body ? (document.body.innerText || "") : "";

  // Descriptive prose for semantic analysis: paragraph-like blocks outside
  // navigation, chrome, tables and forms (whose structure is captured separately).
  var prose = [];
  var proseLength = 0;
  var PROSE_EXCLUDED = "nav,header,footer,aside,table,form,script,style,noscript,template,[role=navigation],[role=menu],[role=menubar],[role=tablist],[aria-hidden=true],[hidden]";
  var blocks = document.body ? document.body.querySelectorAll("p,li,dd,dt,blockquote,figcaption,summary,[role=note],[role=status],[role=alert]") : [];
  for (var b = 0; b < blocks.length && b < 400 && proseLength < 3000; b++) {
    var block = blocks[b];
    if (block.closest(PROSE_EXCLUDED)) continue;
    if (block.querySelector("p,li,dd,blockquote")) continue; // keep leaf blocks only
    // A block that only wraps one link or button is a control (often a record row), not prose.
    var only = block.children.length === 1 ? block.firstElementChild : null;
    if (only && /^(a|button)$/i.test(only.localName) && (only.textContent || "").trim() === (block.textContent || "").trim()) continue;
    var blockText = (block.innerText || "").replace(/\s+/g, " ").trim();
    if (blockText.length < 3) continue;
    prose.push(blockText.slice(0, 400));
    proseLength += blockText.length;
  }

  return {
    url: location.href,
    title: clean(document.title, 300),
    metaDescription: description ? clean(attr(description, "content"), 500) : "",
    language: clean(document.documentElement ? attr(document.documentElement, "lang") : "", 35),
    visibleTextLength: bodyText.replace(/\s+/g, "").length,
    // Used only to fingerprint application states (hashed server-side, never returned).
    textSample: bodyText.replace(/\s+/g, " ").trim().slice(0, 4000),
    // Used only for semantic analysis context (sanitised server-side, never returned).
    proseSample: prose,
    elements: elements,
    anchors: anchors,
    roleCounts: roleCounts,
    truncatedKinds: Object.keys(truncatedKinds),
    challengeMarkers: Object.keys(challengeMarkers),
    stats: stats
  };
})`;
