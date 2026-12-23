package app.betterspotify.party

import kotlin.math.abs

/**
 * A QR code for the address of a party: bytes, error correction M, versions 1 to 10 (213 bytes). The names are the ones of the
 * standard, ISO/IEC 18004.
 */
class QrCode private constructor(private val version: Int) {
    val size = 17 + 4 * version
    private val dark = Array(size) { BooleanArray(size) }

    /** Belongs to a pattern and not to the data. */
    private val fixed = Array(size) { BooleanArray(size) }

    operator fun get(x: Int, y: Int): Boolean = dark[y][x]

    private fun set(x: Int, y: Int, on: Boolean) {
        dark[y][x] = on
        fixed[y][x] = true
    }

    private fun drawPatterns() {
        for (i in 0 until size) {
            set(6, i, i % 2 == 0)
            set(i, 6, i % 2 == 0)
        }
        for ((cx, cy) in listOf(3 to 3, size - 4 to 3, 3 to size - 4)) {
            for (dy in -4..4) for (dx in -4..4) {
                val x = cx + dx
                val y = cy + dy
                if (x in 0 until size && y in 0 until size) maxOf(abs(dx), abs(dy)).let { set(x, y, it != 2 && it != 4) }
            }
        }
        val centers = ALIGNMENT[version - 1]
        for (cy in centers) for (cx in centers) {
            // Not on the three big ones.
            if ((cx == 6 && cy == 6) || (cx == 6 && cy == centers.last()) || (cy == 6 && cx == centers.last())) continue
            for (dy in -2..2) for (dx in -2..2) set(cx + dx, cy + dy, maxOf(abs(dx), abs(dy)) != 1)
        }
        drawFormat(0)
        if (version < 7) return
        val bits = (version shl 12) or remainder(version shl 12, 0x1F25, 12)
        for (i in 0 until 18) {
            val on = bits shr i and 1 == 1
            set(size - 11 + i % 3, i / 3, on)
            set(i / 3, size - 11 + i % 3, on)
        }
    }

    private fun drawFormat(mask: Int) {
        // Error correction M is 00.
        val bits = ((mask shl 10) or remainder(mask shl 10, 0x537, 10)) xor 0x5412
        fun bit(i: Int) = bits shr i and 1 == 1
        for (i in 0..5) set(8, i, bit(i))
        set(8, 7, bit(6))
        set(8, 8, bit(7))
        set(7, 8, bit(8))
        for (i in 9..14) set(14 - i, 8, bit(i))
        for (i in 0..7) set(size - 1 - i, 8, bit(i))
        for (i in 8..14) set(8, size - 15 + i, bit(i))
        set(8, size - 8, true)
    }

    private fun drawData(codewords: ByteArray) {
        var bit = 0
        var right = size - 1
        while (right >= 1) {
            // The column of the timing pattern is left out.
            if (right == 6) right = 5
            for (step in 0 until size) {
                val upward = (right + 1) and 2 == 0
                val y = if (upward) size - 1 - step else step
                for (x in listOf(right, right - 1)) {
                    if (fixed[y][x] || bit >= codewords.size * 8) continue
                    dark[y][x] = codewords[bit shr 3].toInt() shr (7 - (bit and 7)) and 1 == 1
                    bit += 1
                }
            }
            right -= 2
        }
    }

    private fun applyMask(mask: Int) {
        for (y in 0 until size) for (x in 0 until size) {
            val flips = when (mask) {
                0 -> (x + y) % 2 == 0
                1 -> y % 2 == 0
                2 -> x % 3 == 0
                3 -> (x + y) % 3 == 0
                4 -> (x / 3 + y / 2) % 2 == 0
                5 -> x * y % 2 + x * y % 3 == 0
                6 -> (x * y % 2 + x * y % 3) % 2 == 0
                else -> ((x + y) % 2 + x * y % 3) % 2 == 0
            }
            if (flips && !fixed[y][x]) dark[y][x] = !dark[y][x]
        }
    }

    /** How hard the code is to read. */
    private fun penalty(): Int {
        var result = 0
        for (turned in listOf(false, true)) for (a in 0 until size) {
            val line = BooleanArray(size) { b -> if (turned) dark[b][a] else dark[a][b] }
            var run = 1
            for (b in 1..size) {
                if (b < size && line[b] == line[b - 1]) {
                    run += 1
                } else {
                    if (run >= 5) result += run - 2
                    run = 1
                }
            }
            for (b in 0..size - FINDER.size) if (FINDER.indices.all { line[b + it] == FINDER[it] }) {
                val before = (b - 4 until b).all { it < 0 || !line[it] }
                val after = (b + 7 until b + 11).all { it >= size || !line[it] }
                if (before || after) result += 40
            }
        }
        for (y in 0 until size - 1) for (x in 0 until size - 1) {
            if (dark[y][x] == dark[y][x + 1] && dark[y][x] == dark[y + 1][x] && dark[y][x] == dark[y + 1][x + 1]) result += 3
        }
        val share = dark.sumOf { row -> row.count { it } } * 100 / (size * size)
        return result + abs(share - 50) / 5 * 10
    }

    companion object {
        private val FINDER = booleanArrayOf(true, false, true, true, true, false, true)

        /** For M: codewords of error correction per block, then number and data codewords of the blocks. */
        private val BLOCKS = listOf(
            10 to listOf(16), 16 to listOf(28), 26 to listOf(44), 18 to List(2) { 32 }, 24 to List(2) { 43 }, 16 to List(4) { 27 },
            18 to List(4) { 31 }, 22 to listOf(38, 38, 39, 39), 22 to listOf(36, 36, 36, 37, 37), 26 to listOf(43, 43, 43, 43, 44),
        )
        private val ALIGNMENT = listOf(
            emptyList(), listOf(6, 18), listOf(6, 22), listOf(6, 26), listOf(6, 30), listOf(6, 34), listOf(6, 22, 38),
            listOf(6, 24, 42), listOf(6, 26, 46), listOf(6, 28, 50),
        )

        /** Every [mask] from 0 to 7 is right; without one it is the code that is easiest to read. */
        fun of(text: String, mask: Int? = null): QrCode {
            val bytes = text.toByteArray()
            val version = 1 + BLOCKS.indices.first { bytes.size + (if (it < 9) 2 else 3) <= BLOCKS[it].second.sum() }
            val code = QrCode(version)
            code.drawPatterns()
            code.drawData(codewords(bytes, version))
            val best = mask ?: (0..7).minBy {
                code.applyMask(it)
                code.drawFormat(it)
                code.penalty().also { _ -> code.applyMask(it) }
            }
            code.applyMask(best)
            code.drawFormat(best)
            return code
        }

        private fun codewords(bytes: ByteArray, version: Int): ByteArray {
            val (correction, sizes) = BLOCKS[version - 1]
            val bits = StringBuilder("0100").append(bytes.size.toString(2).padStart(if (version < 10) 8 else 16, '0'))
            for (byte in bytes) bits.append((byte.toInt() and 0xFF).toString(2).padStart(8, '0'))
            val capacity = sizes.sum() * 8
            bits.append("0".repeat(minOf(4, capacity - bits.length)))
            while (bits.length % 8 != 0) bits.append('0')
            var pad = 0xEC
            while (bits.length < capacity) {
                bits.append(pad.toString(2).padStart(8, '0'))
                pad = pad xor (0xEC xor 0x11)
            }
            val data = bits.chunked(8).map { it.toInt(2) }
            var from = 0
            val blocks = sizes.map { size -> data.subList(from, from + size).also { from += size } }
            val corrections = blocks.map { reedSolomon(it, correction) }
            // The blocks are woven into each other, so that a stain hits all of them a little.
            val woven = (0 until sizes.max()).flatMap { i -> blocks.mapNotNull { it.getOrNull(i) } } +
                (0 until correction).flatMap { i -> corrections.map { it[i] } }
            return ByteArray(woven.size) { woven[it].toByte() }
        }

        private fun reedSolomon(data: List<Int>, count: Int): List<Int> {
            var divisor = listOf(1)
            var root = 1
            repeat(count) {
                divisor = (divisor + 0).zip(listOf(0) + divisor.map { times(it, root) }) { a, b -> a xor b }
                root = times(root, 2)
            }
            val rest = (data + List(count) { 0 }).toMutableList()
            for (i in data.indices) {
                val factor = rest[i]
                for (j in divisor.indices) rest[i + j] = rest[i + j] xor times(divisor[j], factor)
            }
            return rest.takeLast(count)
        }

        /** In the field of 256 elements with the polynomial 0x11D. */
        private fun times(a: Int, b: Int): Int {
            var result = 0
            for (i in 7 downTo 0) {
                result = (result shl 1) xor ((result shr 7) * 0x11D)
                if (b shr i and 1 == 1) result = result xor a
            }
            return result
        }

        private fun remainder(value: Int, divisor: Int, bits: Int): Int {
            var rest = value
            while (rest shr bits != 0) rest = rest xor (divisor shl (31 - Integer.numberOfLeadingZeros(rest) - bits))
            return rest
        }
    }
}
