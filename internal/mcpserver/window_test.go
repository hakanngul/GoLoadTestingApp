package mcpserver

import "testing"

func TestWindowQuery(t *testing.T) {
	cases := []struct {
		name     string
		w        string
		from, to float64
		want     string
		wantErr  bool
	}{
		{name: "empty is the whole run", want: "window=full"},
		{name: "blank is the whole run", w: "  ", want: "window=full"},
		{name: "full", w: "full", want: "window=full"},
		{name: "full is case-insensitive", w: "FULL", want: "window=full"},
		{name: "steady is explicit", w: "steady", want: "window=steady"},
		{name: "from and to make it custom", from: 5, to: 15, want: "from=5&to=15&window=custom"},
		{name: "steady with from and to is custom", w: "steady", from: 5, to: 15, want: "from=5&to=15&window=custom"},
		{name: "custom", w: "custom", from: 2, to: 4, want: "from=2&to=4&window=custom"},
		{name: "unknown", w: "bogus", wantErr: true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			q, err := windowQuery(c.w, c.from, c.to)
			if c.wantErr {
				if err == nil {
					t.Fatalf("windowQuery(%q) = %q, want an error", c.w, q.Encode())
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if got := q.Encode(); got != c.want {
				t.Fatalf("windowQuery(%q, %v, %v) = %q, want %q", c.w, c.from, c.to, got, c.want)
			}
		})
	}
}
