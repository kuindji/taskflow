export interface SdkHtmlRender {
    renderId: string;
    title: string;
    height: number;
    heights?: [width: number, height: number][];
}
export interface HtmlRenderTheme {
    appearance: "dark" | "light";
    variables: Record<string, string>;
}
export interface HtmlRenderFonts {
    sans: string;
    mono: string;
}
