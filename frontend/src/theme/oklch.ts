/** OKLCH to sRGB, for the few places that need a finished color: the browser's `theme-color` and the contrast test. */

type Rgb = [number, number, number];

function linearRgb(lightness: number, chroma: number, hue: number): Rgb {
  const angle = (hue * Math.PI) / 180;
  const a = chroma * Math.cos(angle);
  const b = chroma * Math.sin(angle);
  const long = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const medium = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const short = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short,
    -1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short,
    -0.0041960863 * long - 0.7034186147 * medium + 1.707614701 * short,
  ];
}

/** Linear sRGB; colors outside the gamut lose chroma until they fit, like in browsers. */
export function oklchToLinear(lightness: number, chroma: number, hue: number): Rgb {
  let current = chroma;
  let rgb = linearRgb(lightness, current, hue);
  while (current > 0 && rgb.some((value) => value < -0.0005 || value > 1.0005)) {
    current = Math.max(0, current - 0.002);
    rgb = linearRgb(lightness, current, hue);
  }
  return rgb.map((value) => Math.min(1, Math.max(0, value))) as Rgb;
}

export function oklchToHex(lightness: number, chroma: number, hue: number): string {
  const channels = oklchToLinear(lightness, chroma, hue).map((value) => {
    const encoded = value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;
    return Math.round(encoded * 255)
      .toString(16)
      .padStart(2, "0");
  });
  return `#${channels.join("")}`;
}
