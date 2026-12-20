const paths = {
  file: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z M14 2v6h6 M8 13h8 M8 17h6",
  calendar: "M8 2v4 M16 2v4 M3 10h18 M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z",
  device: "M3 5h18v12H3z M8 21h8 M12 17v4",
  save: "M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12l4 4v12a2 2 0 0 1-2 2Z M7 21v-8h10v8 M7 3v5h8V3",
  spinner: "M21 12a9 9 0 1 1-9-9",
  pencil: "M13.5 6.5l4 4 M4 20l4.3-1 11-11a2.8 2.8 0 0 0-4-4l-11 11Z",
  eye: "M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z M14.5 12a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z",
  plus: "M12 5v14 M5 12h14",
  close: "m6 6 12 12 M6 18 18 6",
  bold: "M6 4h8a4 4 0 1 1 0 8H6z M6 12h9a4 4 0 1 1 0 8H6z",
  italic: "M11 4h8 M5 20h8 M15 4 9 20",
  strike: "M6 7c0-2 2.5-3 6-3 3 0 5 1 6 2 M6 18c1 1.5 3 2 6 2 3.5 0 6-1 6-3 0-2-1.5-3-4-4 M3 12h18",
  code: "m7 7-5 5 5 5 M17 7l5 5-5 5 M14 6l-4 12",
  heading: "M5 5v14 M15 5v14 M5 12h10 M20 15h.01",
  bulletList: "M9 6h12 M9 12h12 M9 18h12 M4 6h.01 M4 12h.01 M4 18h.01",
  orderedList: "M10 6h11 M10 12h11 M10 18h11 M4 8V4H3 M3 12c0-1.5 3-1.5 3 0 0 1-2 1.5-3 3h3 M3 18h3l-1.5 1.5L6 21H3",
  blockquote: "M3 12h6V6H3v6c0 3 0 4-1 5 M14 12h6V6h-6v6c0 3 0 4-1 5",
  horizontalRule: "M4 12h16",
  link: "m10 13 4-4 M9 15l-1 1a3.5 3.5 0 0 1-5-5l4-4a3.5 3.5 0 0 1 5 0 M15 9l1-1a3.5 3.5 0 0 1 5 5l-4 4a3.5 3.5 0 0 1-5 0",
  undo: "M9 14 4 9l5-5 M4 9h10a5 5 0 0 1 0 10h-2",
  redo: "m15 14 5-5-5-5 M20 9H10a5 5 0 0 0 0 10h2",
} as const

export type Icon = keyof typeof paths

export function icon(name: Icon): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg")
  svg.setAttribute("viewBox", "0 0 24 24")
  svg.setAttribute("fill", "none")
  svg.setAttribute("stroke", "currentColor")
  svg.setAttribute("stroke-width", "1.75")
  svg.setAttribute("stroke-linecap", "round")
  svg.setAttribute("stroke-linejoin", "round")
  svg.setAttribute("aria-hidden", "true")
  const path = document.createElementNS(svg.namespaceURI, "path")
  path.setAttribute("d", paths[name])
  svg.append(path)
  return svg
}
