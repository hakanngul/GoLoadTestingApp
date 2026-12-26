// Command target is the server the benchmark loads. It counts requests
// itself, so the comparison does not rely on what each tool reports.
package main

import (
	"encoding/json"
	"log"
	"net/http"
	"sync"
	"time"
)

var (
	mu      sync.Mutex
	seconds = map[int64]int{} // requests per wall-clock second
	delays  []float64         // ms spent in /delay
)

func count() {
	now := time.Now().Unix()
	mu.Lock()
	seconds[now]++
	mu.Unlock()
}

func main() {
	body := []byte(`{"items":[{"id":1,"name":"one"},{"id":2,"name":"two"},{"id":3,"name":"three"}]}`)
	http.HandleFunc("/fast", func(w http.ResponseWriter, _ *http.Request) {
		count()
		w.Header().Set("Content-Type", "application/json")
		w.Write(body)
	})
	http.HandleFunc("/delay", func(w http.ResponseWriter, _ *http.Request) {
		start := time.Now()
		time.Sleep(20 * time.Millisecond)
		w.Write(body)
		d := time.Since(start).Seconds() * 1000
		count()
		mu.Lock()
		delays = append(delays, d)
		mu.Unlock()
	})
	// Returns what was counted and starts over.
	http.HandleFunc("/stats", func(w http.ResponseWriter, _ *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		json.NewEncoder(w).Encode(map[string]any{"seconds": seconds, "delays": delays})
		seconds, delays = map[int64]int{}, nil
	})
	log.Fatal(http.ListenAndServe("127.0.0.1:9100", nil))
}
