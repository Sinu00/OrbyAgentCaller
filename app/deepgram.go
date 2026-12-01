package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"time"
)

// deepgram turns speech into text: your turns in fast mode, and voice-note
// previews in "is calling" notifications. Set DEEPGRAM_API_KEY to enable it.
type deepgram struct {
	key    string
	client *http.Client
}

func newDeepgram(key string) *deepgram {
	return &deepgram{key: key, client: &http.Client{Timeout: 20 * time.Second}}
}

func (d *deepgram) enabled() bool { return d.key != "" }

func (d *deepgram) transcribe(ctx context.Context, audio []byte, mime string) (string, error) {
	if d.key == "" {
		return "", errors.New("fast mode needs a speech key (DEEPGRAM_API_KEY)")
	}
	q := url.Values{"model": {"nova-3"}, "smart_format": {"true"}, "punctuate": {"true"}, "detect_language": {"true"}}
	var last error
	for attempt := 0; attempt < 3; attempt++ {
		req, _ := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.deepgram.com/v1/listen?"+q.Encode(), bytes.NewReader(audio))
		req.Header.Set("Authorization", "Token "+d.key)
		req.Header.Set("Content-Type", mime)
		resp, err := d.client.Do(req)
		if err != nil {
			last = err
			continue
		}
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			last = fmt.Errorf("deepgram %d: %.200s", resp.StatusCode, body)
			if resp.StatusCode < 500 {
				break
			}
			continue
		}
		var out struct {
			Results struct {
				Channels []struct {
					Alternatives []struct {
						Transcript string `json:"transcript"`
					} `json:"alternatives"`
				} `json:"channels"`
			} `json:"results"`
		}
		if err := json.Unmarshal(body, &out); err != nil {
			return "", err
		}
		if len(out.Results.Channels) == 0 || len(out.Results.Channels[0].Alternatives) == 0 {
			return "", nil
		}
		return out.Results.Channels[0].Alternatives[0].Transcript, nil
	}
	return "", last
}

func jsonMarshal(v any) ([]byte, error) { return json.Marshal(v) }
