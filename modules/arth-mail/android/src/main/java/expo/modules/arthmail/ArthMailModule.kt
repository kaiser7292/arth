package expo.modules.arthmail

import android.util.Base64
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketTimeoutException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLSocket
import javax.net.ssl.SSLSocketFactory

/**
 * An encrypted (TLS) connection to a mail server, and nothing more (docs/EMAIL_IMAP_PROPOSAL.md
 * section 5.1). IMAP itself is spoken in TypeScript (services/email/imap), so it can be tested
 * without a phone.
 *
 *  - Only servers on ALLOWED are opened. Anything else is refused before a byte is sent.
 *  - TLS 1.2 or 1.3 only, with the phone's trusted certificates. No pinning (Android advises against it).
 *  - The server's name is checked against its certificate HERE. A raw SSLSocket doesn't do this
 *    by itself: without it, someone on the same Wi-Fi could pose as Gmail and receive the app
 *    password. The check runs right after the handshake, before anything is written.
 *  - 15 seconds to find the server, 15 to connect, 60 per read. A read that times out closes the connection.
 *
 * Reading is pulled by JavaScript (read() returns the next chunk), so nothing arrives before
 * JavaScript is ready for it. Each connection has its own thread, so a slow read never blocks
 * other native modules.
 */
class ArthMailModule : Module() {
  private class Connection(
    val socket: SSLSocket,
    val input: InputStream,
    val output: OutputStream,
    val worker: ExecutorService,
  )

  private class MailException(val code: String, message: String) : Exception(message)

  private val connections = ConcurrentHashMap<Int, Connection>()
  private val nextId = AtomicInteger(1)
  private val opener: ExecutorService = Executors.newSingleThreadExecutor()
  private val resolver: ExecutorService = Executors.newCachedThreadPool()

  /** Runs on the connection's own thread; a connection closed meanwhile rejects as closed. */
  private fun onWorker(conn: Connection, promise: Promise, task: () -> Unit) {
    try {
      conn.worker.execute(Runnable { task() })
    } catch (e: RejectedExecutionException) {
      promise.reject("ERR_MAIL_CLOSED", "The connection is closed.", null)
    }
  }

  override fun definition() = ModuleDefinition {
    Name("ArthMail")

    /** Opens the connection and checks the server's name. Resolves { id, protocol, cipher }. */
    AsyncFunction("open") { host: String, port: Int, promise: Promise ->
      opener.execute {
        try {
          promise.resolve(openConnection(host, port))
        } catch (e: MailException) {
          promise.reject(e.code, e.message, null)
        } catch (e: SocketTimeoutException) {
          promise.reject("ERR_MAIL_TIMEOUT", "The mail server didn't answer in time.", null)
        } catch (e: Exception) {
          promise.reject("ERR_MAIL_CONNECT", e.message ?: e.javaClass.simpleName, null)
        }
      }
    }

    /** Sends bytes (base64). */
    AsyncFunction("write") { id: Int, base64: String, promise: Promise ->
      val conn = connections[id] ?: return@AsyncFunction promise.reject("ERR_MAIL_CLOSED", "The connection is closed.", null)
      onWorker(conn, promise) {
        try {
          conn.output.write(Base64.decode(base64, Base64.NO_WRAP))
          conn.output.flush()
          promise.resolve(null)
        } catch (e: Exception) {
          closeConnection(id)
          promise.reject("ERR_MAIL_WRITE", e.message ?: e.javaClass.simpleName, null)
        }
      }
    }

    /** The next chunk received (base64), or null when the server has closed the connection. */
    AsyncFunction("read") { id: Int, promise: Promise ->
      val conn = connections[id] ?: return@AsyncFunction promise.reject("ERR_MAIL_CLOSED", "The connection is closed.", null)
      onWorker(conn, promise) {
        try {
          val buffer = ByteArray(CHUNK_BYTES)
          val n = conn.input.read(buffer)
          if (n < 0) {
            closeConnection(id)
            promise.resolve(null)
          } else {
            promise.resolve(Base64.encodeToString(buffer, 0, n, Base64.NO_WRAP))
          }
        } catch (e: SocketTimeoutException) {
          closeConnection(id)
          promise.reject("ERR_MAIL_TIMEOUT", "The mail server stopped answering.", null)
        } catch (e: Exception) {
          closeConnection(id)
          promise.reject("ERR_MAIL_READ", e.message ?: e.javaClass.simpleName, null)
        }
      }
    }

    AsyncFunction("close") { id: Int ->
      closeConnection(id)
    }

    OnDestroy {
      for (id in connections.keys.toList()) closeConnection(id)
      opener.shutdownNow()
      resolver.shutdownNow()
    }
  }

  private fun openConnection(host: String, port: Int): Map<String, Any> {
    val name = host.trim().lowercase()
    if ("$name:$port" !in ALLOWED) {
      throw MailException("ERR_MAIL_SERVER_NOT_ALLOWED", "Arth doesn't connect to $name:$port.")
    }
    // The name lookup gets its own time limit: InetSocketAddress would look it up with none.
    val lookup = resolver.submit<InetAddress> { InetAddress.getByName(name) }
    val address = try {
      lookup.get(CONNECT_TIMEOUT_MS.toLong(), TimeUnit.MILLISECONDS)
    } catch (e: TimeoutException) {
      lookup.cancel(true)
      throw MailException("ERR_MAIL_TIMEOUT", "Couldn't find $name in time. Check the internet connection.")
    } catch (e: ExecutionException) {
      throw MailException("ERR_MAIL_CONNECT", "Couldn't find $name. Check the internet connection.")
    }
    val raw = Socket()
    var ssl: SSLSocket? = null
    try {
      raw.connect(InetSocketAddress(address, port), CONNECT_TIMEOUT_MS)
      raw.soTimeout = READ_TIMEOUT_MS
      // Layering over the connected socket with the host name also sends it as SNI.
      val factory = SSLSocketFactory.getDefault() as SSLSocketFactory
      val s = factory.createSocket(raw, name, port, true) as SSLSocket
      ssl = s
      val protocols = s.supportedProtocols.filter { it == "TLSv1.3" || it == "TLSv1.2" }.toTypedArray()
      if (protocols.isEmpty()) throw MailException("ERR_MAIL_TLS", "This phone can't make a TLS 1.2 or 1.3 connection.")
      s.enabledProtocols = protocols
      s.soTimeout = READ_TIMEOUT_MS
      // First layer: the handshake itself fails on a certificate for another name. The explicit
      // check below stays as the second layer.
      s.sslParameters = s.sslParameters.apply { endpointIdentificationAlgorithm = "HTTPS" }
      s.startHandshake()
      val session = s.session
      if (!HttpsURLConnection.getDefaultHostnameVerifier().verify(name, session)) {
        throw MailException("ERR_MAIL_NAME_CHECK", "The server's certificate isn't for $name. Arth stopped before sending anything.")
      }
      val id = nextId.getAndIncrement()
      connections[id] = Connection(s, s.inputStream, s.outputStream, Executors.newSingleThreadExecutor())
      return mapOf("id" to id, "protocol" to session.protocol, "cipher" to session.cipherSuite)
    } catch (e: Exception) {
      try { ssl?.close() } catch (_: IOException) {}
      try { raw.close() } catch (_: IOException) {}
      throw e
    }
  }

  private fun closeConnection(id: Int) {
    val conn = connections.remove(id) ?: return
    try { conn.socket.close() } catch (_: IOException) {}
    conn.worker.shutdown()
  }

  companion object {
    /** host:port pairs Arth may open. Adding one is a code change, on purpose. */
    private val ALLOWED = setOf("imap.gmail.com:993")
    private const val CONNECT_TIMEOUT_MS = 15_000
    private const val READ_TIMEOUT_MS = 60_000
    private const val CHUNK_BYTES = 64 * 1024
  }
}
