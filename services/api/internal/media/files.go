package media

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strconv"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

// FileLayout is how a stored file is cut into chunks. Every chunk has ChunkSize bytes but
// the last.
type FileLayout struct {
	Key       string
	Size      int64
	ChunkSize int64
}

// Chunks is how many chunks the file has.
func (l FileLayout) Chunks() int {
	if l.ChunkSize <= 0 {
		return 0
	}
	return int((l.Size + l.ChunkSize - 1) / l.ChunkSize)
}

// ChunkBounds is where chunk index starts and how long it is.
func (l FileLayout) ChunkBounds(index int) (offset, length int64) {
	offset = int64(index) * l.ChunkSize
	return offset, min(l.ChunkSize, l.Size-offset)
}

// FileStore keeps files too large to hold in memory. They arrive in chunks, in any order,
// and a chunk can be read as soon as it is written, before the file is complete. The
// caller records which chunks are stored; the store does not check.
type FileStore interface {
	// CreateFile makes room for a file's chunks. PutChunk fails once DeleteFile has run,
	// so a chunk that arrives late can't bring a deleted file back.
	CreateFile(ctx context.Context, file FileLayout) error
	PutChunk(ctx context.Context, file FileLayout, index int, body []byte) error
	// DropChunk undoes a PutChunk whose file turned out to be gone.
	DropChunk(ctx context.Context, file FileLayout, index int) error
	// FinishFile makes a complete file durable.
	FinishFile(ctx context.Context, file FileLayout) error
	// OpenRange reads length bytes from offset. Every chunk it touches must be stored.
	OpenRange(ctx context.Context, file FileLayout, offset, length int64) (io.ReadCloser, error)
	// DeleteFile removes the file. Deleting one that is gone succeeds.
	DeleteFile(ctx context.Context, file FileLayout) error
	// FreeBytes is the space left, when the store can tell.
	FreeBytes() (free int64, known bool)
}

var (
	errFileStore = errors.New("the file could not be stored")
	errFileRead  = errors.New("the file could not be read")
)

// A file is one file on disk, written in place. Chunks that have not arrived are holes.

func (s *DiskStore) CreateFile(_ context.Context, file FileLayout) error {
	path, err := s.path(file.Key)
	if err != nil {
		return err
	}
	if os.MkdirAll(filepath.Dir(path), 0o750) != nil {
		return errFileStore
	}
	created, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o640)
	if err != nil {
		return errFileStore
	}
	return created.Close()
}

func (s *DiskStore) PutChunk(_ context.Context, file FileLayout, index int, body []byte) error {
	path, err := s.path(file.Key)
	if err != nil {
		return err
	}
	// Without O_CREATE: a deleted file stays deleted.
	target, err := os.OpenFile(path, os.O_WRONLY, 0)
	if err != nil {
		return errFileStore
	}
	offset, _ := file.ChunkBounds(index)
	_, err = target.WriteAt(body, offset)
	if closeErr := target.Close(); err != nil || closeErr != nil {
		return errFileStore
	}
	return nil
}

func (s *DiskStore) DropChunk(context.Context, FileLayout, int) error { return nil }

func (s *DiskStore) FinishFile(_ context.Context, file FileLayout) error {
	path, err := s.path(file.Key)
	if err != nil {
		return err
	}
	target, err := os.OpenFile(path, os.O_WRONLY, 0)
	if err != nil {
		return errFileStore
	}
	err = target.Sync()
	if closeErr := target.Close(); err != nil || closeErr != nil {
		return errFileStore
	}
	return nil
}

// fileSection reads a part of a file and closes it.
type fileSection struct {
	*io.SectionReader
	file *os.File
}

func (f fileSection) Close() error { return f.file.Close() }

// WriteTo copies with a buffer larger than fasthttp's 4 KB one.
func (f fileSection) WriteTo(w io.Writer) (int64, error) {
	return io.CopyBuffer(onlyWriter{w}, onlyReader{f.SectionReader}, make([]byte, 128*1024))
}

// These hide the ReaderFrom and WriterTo that would make io.CopyBuffer ignore its buffer.
type onlyWriter struct{ io.Writer }
type onlyReader struct{ io.Reader }

func (s *DiskStore) OpenRange(_ context.Context, file FileLayout, offset, length int64) (io.ReadCloser, error) {
	path, err := s.path(file.Key)
	if err != nil {
		return nil, err
	}
	source, err := os.Open(path)
	if err != nil {
		return nil, errFileRead
	}
	return fileSection{io.NewSectionReader(source, offset, length), source}, nil
}

func (s *DiskStore) DeleteFile(_ context.Context, file FileLayout) error {
	path, err := s.path(file.Key)
	if err != nil {
		return err
	}
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return errFileStore
	}
	return nil
}

func (s *DiskStore) FreeBytes() (int64, bool) {
	free, err := diskFree(s.root)
	return free, err == nil
}

// On S3 each chunk is an object of its own, <key>/<index>. A multipart upload can't be
// read until it is complete, and people download a file while it is still being sent.

func chunkKey(file FileLayout, index int) (string, error) {
	key, err := validKey(file.Key)
	if err != nil {
		return "", err
	}
	return key + "/" + strconv.Itoa(index), nil
}

func (s *S3Store) CreateFile(context.Context, FileLayout) error { return nil }
func (s *S3Store) FinishFile(context.Context, FileLayout) error { return nil }
func (s *S3Store) FreeBytes() (int64, bool)                     { return 0, false }

func (s *S3Store) PutChunk(ctx context.Context, file FileLayout, index int, body []byte) error {
	key, err := chunkKey(file, index)
	if err != nil {
		return err
	}
	if _, err := s.files.PutObject(ctx, &s3.PutObjectInput{
		Bucket: aws.String(s.bucket), Key: aws.String(key), Body: bytes.NewReader(body),
		ContentType: aws.String("application/octet-stream"),
	}); err != nil {
		return errFileStore
	}
	return nil
}

func (s *S3Store) DropChunk(ctx context.Context, file FileLayout, index int) error {
	key, err := chunkKey(file, index)
	if err != nil {
		return err
	}
	return s.Delete(ctx, key)
}

func (s *S3Store) DeleteFile(ctx context.Context, file FileLayout) error {
	for index := range file.Chunks() {
		if err := s.DropChunk(ctx, file, index); err != nil {
			return err
		}
	}
	return nil
}

func (s *S3Store) OpenRange(ctx context.Context, file FileLayout, offset, length int64) (io.ReadCloser, error) {
	reader := &s3Range{ctx: ctx, store: s, file: file, offset: offset, left: length}
	// Open the first object now, so a missing file is an error and not a broken answer.
	if length > 0 {
		if err := reader.open(); err != nil {
			return nil, err
		}
	}
	return reader, nil
}

// s3Range reads across chunk objects, one at a time.
type s3Range struct {
	ctx    context.Context
	store  *S3Store
	file   FileLayout
	offset int64
	left   int64
	body   io.ReadCloser
}

func (r *s3Range) open() error {
	index := int(r.offset / r.file.ChunkSize)
	start, length := r.file.ChunkBounds(index)
	key, err := chunkKey(r.file, index)
	if err != nil {
		return err
	}
	from := r.offset - start
	to := min(length, from+r.left) - 1
	result, err := r.store.files.GetObject(r.ctx, &s3.GetObjectInput{
		Bucket: aws.String(r.store.bucket), Key: aws.String(key),
		Range: aws.String("bytes=" + strconv.FormatInt(from, 10) + "-" + strconv.FormatInt(to, 10)),
	})
	if err != nil {
		return errFileRead
	}
	r.body = result.Body
	return nil
}

func (r *s3Range) Read(p []byte) (int, error) {
	for {
		if r.left <= 0 {
			return 0, io.EOF
		}
		if r.body == nil {
			if err := r.open(); err != nil {
				return 0, err
			}
		}
		n, err := r.body.Read(p[:min(int64(len(p)), r.left)])
		r.offset += int64(n)
		r.left -= int64(n)
		if errors.Is(err, io.EOF) {
			_ = r.body.Close()
			r.body = nil
			err = nil
			// An object that ends before its chunk does would be opened again for ever.
			if r.left > 0 && r.offset%r.file.ChunkSize != 0 {
				return n, io.ErrUnexpectedEOF
			}
		}
		if n > 0 || err != nil {
			return n, err
		}
	}
}

func (r *s3Range) Close() error {
	if r.body == nil {
		return nil
	}
	err := r.body.Close()
	r.body = nil
	return err
}
