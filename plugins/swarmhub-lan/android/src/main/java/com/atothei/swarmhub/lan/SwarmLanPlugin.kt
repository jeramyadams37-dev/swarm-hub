package com.atothei.swarmhub.lan

import android.content.Context
import android.net.wifi.WifiManager
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import kotlin.concurrent.thread

/**
 * SwarmLan — the native half of Swarm Hub Hotspot Mode.
 *
 * A Capacitor WebView cannot open raw UDP/TCP sockets, so all LAN
 * traffic goes through this deliberately tiny plugin:
 *
 *  - start(port): bind a broadcast-capable DatagramSocket, hold a WiFi
 *    MulticastLock (without it, Android drops broadcast/multicast
 *    packets while the WiFi radio power-saves), and pump every received
 *    datagram to JS as a "packet" event {address, port, data}.
 *  - send(address, port, data): fire one UTF-8 datagram.
 *  - stop(): close the socket, release the lock.
 *
 * All protocol logic (hello/peer table/acks) lives in the web layer
 * (src/hotspot/protocol.ts) where it is unit-tested. This class knows
 * nothing about Swarm Hub packets — it moves text datagrams, period.
 *
 * Traffic is plaintext on the local network. Nothing here talks to the
 * internet: the socket only ever sends where JS tells it, and the JS
 * layer only ever addresses the LAN broadcast + discovered LAN peers.
 */
@CapacitorPlugin(name = "SwarmLan")
class SwarmLanPlugin : Plugin() {

    private var socket: DatagramSocket? = null
    private var receiverThread: Thread? = null

    @Volatile
    private var running = false
    private var multicastLock: WifiManager.MulticastLock? = null
    private var boundPort: Int = 0

    @PluginMethod
    fun start(call: PluginCall) {
        val port = call.getInt("port") ?: DEFAULT_PORT
        if (running && socket != null && boundPort == port) {
            call.resolve(startResult(port))
            return
        }
        stopLocked()
        try {
            val s = DatagramSocket(null)
            s.reuseAddress = true
            s.bind(InetSocketAddress(port))
            s.broadcast = true
            socket = s
            boundPort = port
            acquireMulticastLock()
            running = true
            receiverThread = thread(name = "SwarmLanRx", isDaemon = true) { receiveLoop(s) }
            call.resolve(startResult(port))
        } catch (e: Exception) {
            socket = null
            boundPort = 0
            call.reject("Could not open UDP port $port: ${e.message}", e)
        }
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        stopLocked()
        call.resolve()
    }

    @PluginMethod
    fun send(call: PluginCall) {
        val address = call.getString("address")
        val data = call.getString("data")
        val port = call.getInt("port") ?: boundPort
        val s = socket
        if (address.isNullOrEmpty() || data == null) {
            call.reject("send needs an address and data")
            return
        }
        if (s == null || !running) {
            call.reject("SwarmLan is not started")
            return
        }
        // Sending can block on a bad route; keep it off the bridge thread.
        thread(name = "SwarmLanTx", isDaemon = true) {
            try {
                val bytes = data.toByteArray(Charsets.UTF_8)
                val packet = DatagramPacket(bytes, bytes.size, InetAddress.getByName(address), port)
                s.send(packet)
                call.resolve()
            } catch (e: Exception) {
                call.reject("UDP send to $address:$port failed: ${e.message}", e)
            }
        }
    }

    override fun handleOnDestroy() {
        stopLocked()
        super.handleOnDestroy()
    }

    private fun receiveLoop(s: DatagramSocket) {
        val buffer = ByteArray(MAX_PACKET_BYTES)
        while (running && !s.isClosed) {
            try {
                val packet = DatagramPacket(buffer, buffer.size)
                s.receive(packet)
                val text = String(packet.data, packet.offset, packet.length, Charsets.UTF_8)
                val ev = JSObject()
                ev.put("address", packet.address?.hostAddress ?: "")
                ev.put("port", packet.port)
                ev.put("data", text)
                notifyListeners("packet", ev)
            } catch (e: Exception) {
                if (!running || s.isClosed) return
                // A transient receive error should not kill discovery;
                // loop and listen again.
            }
        }
    }

    private fun startResult(port: Int): JSObject {
        val res = JSObject()
        res.put("port", port)
        res.put("addresses", localAddresses())
        return res
    }

    /**
     * This device's IPv4 address + subnet broadcast per usable
     * interface. The JS layer says hello to 255.255.255.255 AND to each
     * of these broadcast addresses — some hotspots/routers swallow the
     * global broadcast but pass the subnet one.
     */
    private fun localAddresses(): JSArray {
        val arr = JSArray()
        try {
            val ifaces = NetworkInterface.getNetworkInterfaces()
            while (ifaces.hasMoreElements()) {
                val iface = ifaces.nextElement()
                if (!iface.isUp || iface.isLoopback || iface.isVirtual) continue
                val addrs = iface.inetAddresses
                while (addrs.hasMoreElements()) {
                    val addr = addrs.nextElement()
                    val host = addr.hostAddress ?: continue
                    if (addr.isLoopbackAddress || host.contains(":")) continue // IPv4 only
                    val o = JSObject()
                    o.put("address", host)
                    o.put("broadcast", broadcastOf(iface, addr))
                    arr.put(o)
                }
            }
        } catch (e: Exception) {
            // Advisory only — JS falls back to 255.255.255.255.
        }
        return arr
    }

    private fun broadcastOf(iface: NetworkInterface, addr: InetAddress): String? {
        try {
            for (ia in iface.interfaceAddresses) {
                if (ia.address == addr) return ia.broadcast?.hostAddress
            }
        } catch (e: Exception) {
            // ignore — null broadcast is handled in JS
        }
        return null
    }

    private fun acquireMulticastLock() {
        try {
            val wm = context.getSystemService(Context.WIFI_SERVICE) as WifiManager
            @Suppress("DEPRECATION")
            val lock = wm.createMulticastLock("swarmhub-lan")
            lock.setReferenceCounted(false)
            lock.acquire()
            multicastLock = lock
        } catch (e: Exception) {
            // Best effort: on many devices broadcast receive works
            // without the lock; discovery just gets less reliable.
            multicastLock = null
        }
    }

    private fun stopLocked() {
        running = false
        try {
            socket?.close()
        } catch (e: Exception) {
            // already closed
        }
        socket = null
        receiverThread = null
        try {
            val lock = multicastLock
            if (lock != null && lock.isHeld) lock.release()
        } catch (e: Exception) {
            // lock already released
        }
        multicastLock = null
        boundPort = 0
    }

    companion object {
        const val DEFAULT_PORT = 47654
        const val MAX_PACKET_BYTES = 8192
    }
}
