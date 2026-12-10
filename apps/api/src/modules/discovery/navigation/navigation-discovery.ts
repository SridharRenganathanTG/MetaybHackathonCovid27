import { randomUUID } from "node:crypto";
import type { ExternalLink, NavigationTarget } from "../discovery.types.js";
import type { Sanitizer } from "../extraction/sanitize.js";
import {
  isSameDocument,
  looksLikeDownload,
  looksStateChanging,
  normaliseNavigationUrl
} from "./url-normaliser.js";

/**
 * Turns observed anchors into de-duplicated navigation targets (internal, for
 * future exploration) and external links (recorded, never visited). Nothing
 * here navigates or performs network access.
 */

export interface ObservedAnchor {
  observationId: string | null;
  href: string | null;
  label: string;
  visible: boolean;
  inNavigation: boolean;
  download: boolean;
}

export interface NavigationLimits {
  maxTargets: number;
  maxExternalLinks: number;
  maxLabelsPerTarget: number;
  maxSourcesPerTarget: number;
}

export interface NavigationDiscoveryInput {
  anchors: readonly ObservedAnchor[];
  pageUrl: string;
  isInternal: (url: URL) => boolean;
  sanitizer: Sanitizer;
  observedAt: string;
  limits: NavigationLimits;
}

export interface NavigationDiscoveryResult {
  targets: NavigationTarget[];
  externalLinks: ExternalLink[];
  /** observationId of a link -> targetId of the navigation target it points to. */
  targetIdByObservation: Map<string, string>;
  internalByObservation: Map<string, boolean>;
  skippedSchemes: Record<string, number>;
  targetsTruncated: boolean;
  externalLinksTruncated: boolean;
}

interface TargetAccumulator {
  target: NavigationTarget;
  order: number;
}

function addBounded(list: string[], value: string, max: number): void {
  if (value && !list.includes(value) && list.length < max) list.push(value);
}

export function discoverNavigation(input: NavigationDiscoveryInput): NavigationDiscoveryResult {
  const { anchors, sanitizer, limits } = input;
  const pageUrl = new URL(input.pageUrl);
  const targets = new Map<string, TargetAccumulator>();
  const external = new Map<string, ExternalLink>();
  const targetIdByObservation = new Map<string, string>();
  const internalByObservation = new Map<string, boolean>();
  const skippedSchemes: Record<string, number> = {};
  let targetsTruncated = false;
  let externalLinksTruncated = false;
  let order = 0;

  for (const anchor of anchors) {
    if (!anchor.href) continue;
    const normalised = normaliseNavigationUrl(anchor.href, input.pageUrl);
    if (!normalised.ok) {
      const key = normalised.reason === "non_http_scheme" ? normalised.scheme ?? "unknown" : normalised.reason;
      skippedSchemes[key] = (skippedSchemes[key] ?? 0) + 1;
      continue;
    }
    const url = normalised.url;
    const safeHref = sanitizer.url(url.href);
    if (!safeHref) continue;
    const label = sanitizer.text(anchor.label, 120);
    const internal = input.isInternal(url);
    if (anchor.observationId) internalByObservation.set(anchor.observationId, internal);

    if (!internal) {
      let entry = external.get(safeHref);
      if (!entry) {
        if (external.size >= limits.maxExternalLinks) {
          externalLinksTruncated = true;
          continue;
        }
        entry = { url: safeHref, host: url.hostname, labels: [], occurrences: 0, sourceObservationIds: [] };
        external.set(safeHref, entry);
      }
      entry.occurrences += 1;
      addBounded(entry.labels, label, limits.maxLabelsPerTarget);
      if (anchor.observationId) addBounded(entry.sourceObservationIds, anchor.observationId, limits.maxSourcesPerTarget);
      continue;
    }

    if (isSameDocument(url, pageUrl)) continue;

    let accumulator = targets.get(safeHref);
    if (!accumulator) {
      if (targets.size >= limits.maxTargets) {
        targetsTruncated = true;
        continue;
      }
      accumulator = {
        order: order++,
        target: {
          targetId: `nav_${randomUUID()}`,
          url: safeHref,
          labels: [],
          occurrences: 0,
          sourceObservationIds: [],
          inNavigationMenu: false,
          visible: false,
          potentiallyStateChanging: false,
          likelyDownload: anchor.download || looksLikeDownload(url),
          sourceUrl: input.pageUrl,
          discoveredAt: input.observedAt
        }
      };
      targets.set(safeHref, accumulator);
    }
    const target = accumulator.target;
    target.occurrences += 1;
    target.inNavigationMenu ||= anchor.inNavigation;
    target.visible ||= anchor.visible;
    target.likelyDownload ||= anchor.download;
    target.potentiallyStateChanging ||= looksStateChanging(url, label);
    addBounded(target.labels, label, limits.maxLabelsPerTarget);
    if (anchor.observationId) {
      addBounded(target.sourceObservationIds, anchor.observationId, limits.maxSourcesPerTarget);
      targetIdByObservation.set(anchor.observationId, target.targetId);
    }
  }

  const sortedTargets = [...targets.values()]
    .sort(
      (a, b) =>
        Number(b.target.inNavigationMenu) - Number(a.target.inNavigationMenu) ||
        Number(b.target.visible) - Number(a.target.visible) ||
        a.order - b.order
    )
    .map((entry) => entry.target);

  return {
    targets: sortedTargets,
    externalLinks: [...external.values()],
    targetIdByObservation,
    internalByObservation,
    skippedSchemes,
    targetsTruncated,
    externalLinksTruncated
  };
}
