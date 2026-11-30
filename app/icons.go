package main

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"math"
	"net/http"
	"strconv"
	"sync"
)

// The app icon is drawn here instead of shipped as a PNG file: a warm
// terracotta-to-amber square with a cream voice waveform. iOS needs PNG for
// home-screen icons, and the build only takes text files.

var (
	iconMu    sync.Mutex
	iconCache = map[int][]byte{}
)

func clamp01(v float64) float64 { return math.Max(0, math.Min(1, v)) }

// sdRoundRect is the signed distance from p to a rounded rectangle centred at c.
func sdRoundRect(px, py, cx, cy, hw, hh, r float64) float64 {
	qx := math.Abs(px-cx) - hw + r
	qy := math.Abs(py-cy) - hh + r
	return math.Hypot(math.Max(qx, 0), math.Max(qy, 0)) + math.Min(math.Max(qx, qy), 0) - r
}

func drawIcon(size int, maskable bool) []byte {
	img := image.NewRGBA(image.Rect(0, 0, size, size))
	s := float64(size)
	// warm diagonal gradient with a soft light spot
	c1 := [3]float64{150, 66, 44}   // terracotta
	c2 := [3]float64{226, 160, 92}  // amber
	c3 := [3]float64{120, 138, 170} // dusty blue, faint
	cream := [3]float64{255, 244, 200}
	bars := []float64{0.30, 0.55, 0.85, 0.55, 0.30} // waveform heights
	bw := s * 0.075
	gap := s * 0.045
	total := float64(len(bars))*bw + float64(len(bars)-1)*gap
	x0 := (s-total)/2 + bw/2
	scale := 0.62
	if maskable {
		scale = 0.48 // keep the mark inside the safe zone
	}
	for y := 0; y < size; y++ {
		for x := 0; x < size; x++ {
			fx, fy := float64(x)+0.5, float64(y)+0.5
			t := clamp01((fx + fy) / (2 * s))
			spot := math.Exp(-(math.Pow(fx-s*0.25, 2) + math.Pow(fy-s*0.2, 2)) / (2 * math.Pow(s*0.35, 2)))
			blue := math.Exp(-(math.Pow(fx-s*0.9, 2) + math.Pow(fy-s*0.95, 2)) / (2 * math.Pow(s*0.3, 2)))
			var col [3]float64
			for i := range col {
				col[i] = c1[i]*(1-t) + c2[i]*t
				col[i] = col[i]*(1-0.35*blue) + c3[i]*0.35*blue
				col[i] += 40 * spot
			}
			// waveform bars
			cover := 0.0
			for i, h := range bars {
				cx := x0 + float64(i)*(bw+gap)
				hh := s * scale * h / 2
				d := sdRoundRect(fx, fy, cx, s/2, bw/2, hh, bw/2)
				cover = math.Max(cover, clamp01(0.5-d))
			}
			for i := range col {
				col[i] = col[i]*(1-cover) + cream[i]*cover
			}
			img.Set(x, y, color.RGBA{uint8(clamp01(col[0]/255) * 255), uint8(clamp01(col[1]/255) * 255), uint8(clamp01(col[2]/255) * 255), 255})
		}
	}
	var buf bytes.Buffer
	png.Encode(&buf, img)
	return buf.Bytes()
}

// serveIcon answers /icons/{size}.png and /icons/maskable-{size}.png.
func serveIcon(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	maskable := false
	if len(name) > 9 && name[:9] == "maskable-" {
		maskable = true
		name = name[9:]
	}
	if len(name) < 5 || name[len(name)-4:] != ".png" {
		http.NotFound(w, r)
		return
	}
	size, err := strconv.Atoi(name[:len(name)-4])
	if err != nil || (size != 180 && size != 192 && size != 512) {
		http.NotFound(w, r)
		return
	}
	key := size
	if maskable {
		key = -size
	}
	iconMu.Lock()
	b, ok := iconCache[key]
	if !ok {
		b = drawIcon(size, maskable)
		iconCache[key] = b
	}
	iconMu.Unlock()
	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("Cache-Control", "public, max-age=86400")
	w.Write(b)
}
