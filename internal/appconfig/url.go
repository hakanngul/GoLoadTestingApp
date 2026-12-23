package appconfig

import (
	"fmt"
	"net/url"
)

// parseAbs checks v is an absolute http(s) URL without query or fragment
// and returns it unchanged.
func parseAbs(v string) (string, error) {
	u, err := url.Parse(v)
	if err != nil || u.Host == "" || u.Hostname() == "" {
		return "", fmt.Errorf("public URL must be an absolute URL such as https://goload.example.com")
	}
	if u.Scheme != "https" && u.Scheme != "http" {
		return "", fmt.Errorf("public URL must start with https:// or http://")
	}
	if u.RawQuery != "" || u.Fragment != "" || u.User != nil {
		return "", fmt.Errorf("public URL must not contain a query, a fragment or credentials")
	}
	return v, nil
}
