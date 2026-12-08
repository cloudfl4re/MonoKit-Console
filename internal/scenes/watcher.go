package scenes

import (
	"sync"
	"time"
)

type Watcher struct {
	store    *Store
	onChange func([]SceneSummary, string)
	stopCh   chan struct{}
	once     sync.Once
	known    map[string]int64
}

func NewWatcher(store *Store, onChange func([]SceneSummary, string)) *Watcher {
	return &Watcher{
		store:    store,
		onChange: onChange,
		stopCh:   make(chan struct{}),
		known:    make(map[string]int64),
	}
}

func (w *Watcher) Start() {
	if list, err := w.store.List(); err == nil {
		for _, item := range list {
			w.known[item.FileName] = item.ModifiedAt
		}
	}
	go w.loop()
}

func (w *Watcher) Stop() {
	w.once.Do(func() {
		close(w.stopCh)
	})
}

func (w *Watcher) loop() {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-w.stopCh:
			return
		case <-ticker.C:
			list, err := w.store.List()
			if err != nil {
				continue
			}
			changed := len(list) != len(w.known)
			newest := ""
			var newestTs int64
			next := make(map[string]int64, len(list))
			for _, item := range list {
				next[item.FileName] = item.ModifiedAt
				if prev, ok := w.known[item.FileName]; !ok || prev != item.ModifiedAt {
					changed = true
					if item.ModifiedAt >= newestTs {
						newestTs = item.ModifiedAt
						newest = item.Name
					}
				}
			}
			w.known = next
			if changed && w.onChange != nil {
				w.onChange(list, newest)
			}
		}
	}
}
