"""Measures how fast a Raven server takes in and sends out a file. See README.md."""
import argparse
import hashlib
import http.client
import json
import os
import queue
import statistics
import threading
import time
import urllib.parse
import uuid

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('url', help='the server, for example https://raven.example.org')
parser.add_argument('--size-mb', type=int, default=64)
parser.add_argument('--connections', type=int, default=4)
parser.add_argument('--runs', type=int, default=3)
parser.add_argument('--drop', action='store_true', help='cut every connection halfway through an upload, then resume')
parser.add_argument('--client-version', default='99.0.0', help='what to announce, for servers that require a recent app')
args = parser.parse_args()
if min(args.size_mb, args.connections, args.runs) < 1:
    parser.error('size, connections and runs must be positive')
server = urllib.parse.urlsplit(args.url)
if server.scheme not in ('http', 'https') or not server.hostname or server.path not in ('', '/'):
    parser.error('the URL must be a server address without a path')
SENDER = os.environ['RAVEN_BENCH_SENDER_TOKEN']
RECEIVER = os.environ['RAVEN_BENCH_RECEIVER_TOKEN']
BASE = '/v1/chat/conversations/' + urllib.parse.quote(os.environ['RAVEN_BENCH_CONVERSATION_ID'], safe='')
SIZE = args.size_mb << 20


class Client:
    """One connection, kept open between requests as the app does."""

    def __init__(self, token):
        kind = http.client.HTTPSConnection if server.scheme == 'https' else http.client.HTTPConnection
        self.connection = kind(server.hostname, server.port, timeout=90)
        self.token = token

    def request(self, method, path, body=None, headers=None):
        headers = {'X-Session-ID': self.token, 'X-Raven-Capabilities': 'chat-v1',
                   'X-Raven-Client-Version': args.client_version, **(headers or {})}
        if isinstance(body, dict):
            body = json.dumps(body).encode()
            headers['Content-Type'] = 'application/json'
        self.connection.request(method, path, body, headers)
        response = self.connection.getresponse()
        data = response.read()
        if response.status >= 300:
            raise RuntimeError('%s answered %d: %s' % (method, response.status, data[:200].decode(errors='replace')))
        return response, data

    def json(self, method, path, body=None):
        return json.loads(self.request(method, path, body)[1])


class File:
    """A file sent in a message. Each chunk is random and different, and made when needed, so
    a large file does not have to fit in memory."""

    def __init__(self):
        self.client = Client(SENDER)
        attachment = self.client.json('POST', BASE + '/attachments', {
            'clientUploadId': uuid.uuid4().hex, 'kind': 'file', 'source': 'stored', 'name': 'benchmark.bin',
            'contentType': 'application/octet-stream', 'size': SIZE})['attachment']
        self.path = BASE + '/attachments/' + attachment['id'] + '/file'
        self.chunk = attachment['chunkSize']
        self.count = -(-SIZE // self.chunk)
        self.noise = os.urandom(self.chunk)
        self.message = self.client.json('POST', BASE + '/messages', {
            'clientMessageId': uuid.uuid4().hex, 'body': '', 'attachmentIds': [attachment['id']]})['message']['id']

    def body(self, index):
        length = min(self.chunk, SIZE - index * self.chunk)
        return (index.to_bytes(8, 'big') + self.noise)[:length]

    def upload(self, client, index):
        body = self.body(index)
        client.request('PUT', '%s/chunks/%d' % (self.path, index), body, {'X-Chunk-SHA256': hashlib.sha256(body).hexdigest()})

    def download(self, client, index):
        while True:
            response, body = client.request('GET', '%s/chunks/%d' % (self.path, index))
            if response.status == 204:  # not here yet
                continue
            if body != self.body(index):
                raise RuntimeError('chunk %d came back different' % index)
            return

    def delete(self):
        Client(SENDER).request('DELETE', BASE + '/messages/' + self.message + '?for=everyone')


def start(token, work, indexes, failures):
    """Runs work for every index over the connections, lowest index first."""
    waiting = queue.SimpleQueue()
    for index in indexes:
        waiting.put(index)

    def loop():
        client = Client(token)
        try:
            while not failures:
                work(client, waiting.get_nowait())
        except queue.Empty:
            pass
        except Exception as error:
            failures.append(error)
        finally:
            client.connection.close()

    threads = [threading.Thread(target=loop) for _ in range(args.connections)]
    for thread in threads:
        thread.start()
    return threads


def finish(*groups, failures):
    for group in groups:
        for thread in group:
            thread.join()
    if failures:
        raise failures[0]


def speed(seconds):
    return SIZE / 1e6 / seconds


def measure():
    failures = []
    file = File()
    try:
        begin = time.monotonic()
        finish(start(SENDER, file.upload, range(file.count), failures), failures=failures)
        uploaded = time.monotonic()
        finish(start(RECEIVER, file.download, range(file.count), failures), failures=failures)
        downloaded = time.monotonic()
    finally:
        file.delete()
    # Both at once: the receiver downloads each chunk as it lands.
    file = File()
    try:
        both = time.monotonic()
        finish(start(SENDER, file.upload, range(file.count), failures),
               start(RECEIVER, file.download, range(file.count), failures), failures=failures)
        received = time.monotonic()
    finally:
        file.delete()
    return speed(uploaded - begin), speed(downloaded - uploaded), speed(received - both)


def drop():
    """Uploads half, cuts connections in the middle of a chunk each, asks what arrived and
    sends the rest."""
    failures = []
    file = File()
    try:
        half = file.count // 2
        finish(start(SENDER, file.upload, range(half), failures), failures=failures)
        cut = range(half, min(half + args.connections, file.count))
        sent = 0
        for index in cut:
            client, body = Client(SENDER), file.body(index)
            client.connection.putrequest('PUT', '%s/chunks/%d' % (file.path, index))
            for name, value in {'X-Session-ID': SENDER, 'X-Raven-Capabilities': 'chat-v1', 'X-Raven-Client-Version': args.client_version,
                                'Content-Length': str(len(body)), 'X-Chunk-SHA256': hashlib.sha256(body).hexdigest()}.items():
                client.connection.putheader(name, value)
            client.connection.endheaders()
            client.connection.send(body[:len(body) // 2])
            sent += len(body) // 2
            client.connection.close()
        begin = time.monotonic()
        hashes = Client(SENDER).json('GET', file.path)['hashes']
        missing = [index for index, digest in enumerate(hashes) if not digest]
        file.upload(Client(SENDER), missing[0])
        resumed = time.monotonic()
        finish(start(SENDER, file.upload, missing[1:], failures), failures=failures)
        finish(start(RECEIVER, file.download, range(file.count), failures), failures=failures)
        extra = sum(len(file.body(index)) for index in range(half) if not hashes[index])
    finally:
        file.delete()
    return resumed - begin, (sent + extra) / 1e6


if args.drop:
    for _ in range(args.runs):
        print('first chunk stored %.2f s after resuming, %.1f MB sent again' % drop(), flush=True)
else:
    results = []
    line = 'upload %.1f MB/s, download %.1f MB/s, send to received %.1f MB/s'
    for _ in range(args.runs):
        results.append(measure())
        print(line % results[-1], flush=True)
    print('median: ' + line % tuple(statistics.median(column) for column in zip(*results)))
