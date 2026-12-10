# Shade Tracker – 3D sun & shadow map

Live demo: https://anis00.github.io/shade-tracker/

- 3D buildings (fill-extrusion) with Mapbox GL JS v3, or MapLibre GL + OpenFreeMap when no Mapbox token is set
- Sun position for any date and time in the site's own time zone (SunCalc)
- Shadow polygons computed from building footprints and heights (swept prisms, merged with polygon-clipping, building footprints removed so only shade on open ground is shown)
- Time slider from sunrise to sunset, play button, date picker, sun compass
- "Shade near me": nearest shaded spot from the phone's location, with distance and direction
- English / Arabic (right-to-left) interface and map labels
- Mobile-first layout

Mapbox token: set `MAPBOX_TOKEN` in `index.html` (public `pk.` token restricted to this URL) or open the page with `?token=pk.xxx`.

Author: Anis Harmel
