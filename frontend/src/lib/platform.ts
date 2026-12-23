type NavigatorInfo = Pick<Navigator, "userAgent" | "platform" | "maxTouchPoints">;

export function isIos(nav: NavigatorInfo = navigator): boolean {
  if (/iPhone|iPad|iPod/.test(nav.userAgent)) return true;
  return nav.platform === "MacIntel" && nav.maxTouchPoints > 1;
}

export function isAndroid(nav: Pick<Navigator, "userAgent"> = navigator): boolean {
  return /Android/.test(nav.userAgent);
}

export function isTouchDevice(): boolean {
  return (
    typeof window.matchMedia === "function" && window.matchMedia("(hover: none)").matches
  );
}
