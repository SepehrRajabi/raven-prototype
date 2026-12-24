package http

import (
	"testing"
	"time"
	"unsafe"
)

func TestAKeyOutlivesTheRequestItCameFrom(t *testing.T) {
	locks := newKeyedMutex()
	// Fiber hands out path values that point into a buffer it writes the next request to.
	buffer := []byte("nest-one")
	first := locks.lock(unsafe.String(&buffer[0], len(buffer)))

	second := make(chan func())
	go func() { second <- locks.lock("nest-one") }()
	for {
		locks.mu.Lock()
		entry := locks.locks["nest-one"]
		waiting := entry != nil && entry.holders == 2
		locks.mu.Unlock()
		if waiting {
			break
		}
		time.Sleep(time.Millisecond)
	}
	first()
	release := <-second
	copy(buffer, "nest-two")

	third := make(chan func(), 1)
	go func() { third <- locks.lock("nest-one") }()
	select {
	case <-third:
		t.Fatal("two holders of the same key at once")
	case <-time.After(50 * time.Millisecond):
	}
	release()
	(<-third)()
	if len(locks.locks) != 0 {
		t.Fatalf("%d keys kept after everyone let go", len(locks.locks))
	}
}
