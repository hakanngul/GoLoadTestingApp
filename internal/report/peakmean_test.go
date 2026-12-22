package report

import "testing"

func TestPeakMean(t *testing.T) {
	cases := []struct {
		name   string
		v      []float64
		window int
		want   float64
	}{
		{"empty", nil, 5, 0},
		{"fewer values than a window: plain mean", []float64{10, 20}, 5, 15},
		{"one burst second does not set the peak", []float64{10, 10, 10, 100, 10, 10, 10, 10}, 5, 28},
		{"steady", []float64{50, 50, 50, 50, 50, 50}, 5, 50},
		{"rising: the best window is the last", []float64{1, 2, 3, 4, 5, 6, 7}, 5, 5},
		{"window of one is the plain maximum", []float64{3, 9, 4}, 1, 9},
	}
	for _, c := range cases {
		if got := PeakMean(c.v, c.window); got != c.want {
			t.Errorf("%s: PeakMean = %v, want %v", c.name, got, c.want)
		}
	}
}
