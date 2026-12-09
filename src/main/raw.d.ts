// Vite `?raw` imports resolve to the file's text content (main/node build).
declare module '*?raw' {
  const content: string;
  export default content;
}
