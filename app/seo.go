package main

import (
	"encoding/json"
	"html"
	"regexp"
	"strings"
)

// Pages besides the landing page that search engines should see with their
// own title, description and structured data. The React app renders the
// content; the server sets the head so it's right before any JavaScript runs.

type pageMeta struct {
	Title, Description, URL string
	LD                      []any
}

var guideFAQ = [][2]string{
	{"Can I call Instinct without a Mac?", "Not with Orby yet. Instinct texts you over iMessage, which only runs on Apple computers, so a small helper on your Mac passes your call along."},
	{"Does Instinct know it's me?", "Yes. Orby uses your own Messages chat with Instinct, so the call comes from you, with your history."},
	{"Can I talk to Instinct in Malayalam or other languages?", "Yes. In Natural mode your actual voice goes to Instinct, so any language it understands works."},
	{"Is it free?", "Orby is free and open source. Your Instinct plan still applies."},
	{"Is Orby made by Instinct?", "No. Orby is an independent project and isn't affiliated with or endorsed by Instinct. Instinct may offer its own ways to call it; Orby works through the chat you already have."},
}

func pageMetaFor(path, base string) *pageMeta {
	if path != "/call-instinct" {
		return nil
	}
	url := base + "/call-instinct"
	faq := []any{}
	for _, qa := range guideFAQ {
		faq = append(faq, map[string]any{"@type": "Question", "name": qa[0],
			"acceptedAnswer": map[string]any{"@type": "Answer", "text": qa[1]}})
	}
	step := func(n int, name, text string) map[string]any {
		return map[string]any{"@type": "HowToStep", "position": n, "name": name, "text": text}
	}
	return &pageMeta{
		Title:       "How to call Instinct (and talk to it out loud) · Orby",
		Description: "How to call Instinct and speak to it out loud: set up Orby on your iPhone and Mac in about two minutes, then tap Call Instinct. Works in any language, and Instinct can call you back.",
		URL:         url,
		LD: []any{
			map[string]any{"@context": "https://schema.org", "@type": "HowTo", "name": "How to call Instinct",
				"description": "Call Instinct, the AI agent you text on iMessage, and talk to it out loud with Orby.",
				"totalTime":   "PT2M", "image": base + "/og.jpg",
				"step": []any{
					step(1, "Open Orby on your iPhone", "Go to orby.craftit.here in Safari, tap Try Orby, and add it to your Home Screen."),
					step(2, "Connect your Mac", "Open orby.craftit.here/mac on your Mac, type the 4-letter code from your phone, paste one line in Terminal and allow Messages access. Orby finds your Instinct chat."),
					step(3, "Tap Call Instinct", "Talk like on a phone call. Instinct answers in its own voice."),
				}},
			map[string]any{"@context": "https://schema.org", "@type": "FAQPage", "mainEntity": faq},
		},
	}
}

var (
	reTitle = regexp.MustCompile(`<title>[^<]*</title>`)
	reMeta  = regexp.MustCompile(`(<meta (?:name|property)="(description|og:title|og:description|og:url|twitter:title|twitter:description)" content=")[^"]*(" />)`)
	reCanon = regexp.MustCompile(`<link rel="canonical" href="[^"]*" />`)
	reLD    = regexp.MustCompile(`(?s)<script type="application/ld\+json">.*?</script>`)
)

// withMeta rewrites index.html's head for a page.
func withMeta(index string, m *pageMeta) string {
	t, d := html.EscapeString(m.Title), html.EscapeString(m.Description)
	out := reTitle.ReplaceAllString(index, "<title>"+t+"</title>")
	out = reMeta.ReplaceAllStringFunc(out, func(tag string) string {
		g := reMeta.FindStringSubmatch(tag)
		v := d
		switch g[2] {
		case "og:title", "twitter:title":
			v = t
		case "og:url":
			v = m.URL
		}
		return g[1] + v + g[3]
	})
	out = reCanon.ReplaceAllString(out, `<link rel="canonical" href="`+m.URL+`" />`)
	ld, _ := json.Marshal(m.LD)
	out = reLD.ReplaceAllLiteralString(out, `<script type="application/ld+json">`+strings.ReplaceAll(string(ld), "</", `<\/`)+`</script>`)
	return out
}
