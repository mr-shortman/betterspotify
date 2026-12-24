package app.homejam.offline

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.storage.StorageManager
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import androidx.core.net.toUri
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.concurrent.ConcurrentHashMap

/** A song that is being written. Until [finish] nobody sees it. */
interface Part {
    val output: OutputStream

    /** Its size in bytes. */
    fun finish(): Long
    fun drop()
}

/** Where songs lie as `{youtube_id}.m4a`: in the app, or in a folder the user chose. Methods may throw an [IOException]. */
interface SongPlace {
    val id: String

    /** Size in bytes by YouTube id, or null when it cannot be reached: deleted, or on a card that is not there. */
    fun list(): Map<String, Long>?

    /** For the player. */
    fun address(youtubeId: String): String
    fun read(youtubeId: String): InputStream
    fun begin(youtubeId: String): Part
    fun delete(youtubeId: String)

    /** Not used any more: an empty folder goes too. */
    fun leave()

    companion object {
        const val AUDIO = ".m4a"
        const val PART = ".part"

        /** Made inside of the folder the user picks, so everything in it is ours to delete. */
        const val FOLDER = "Homejam"
    }
}

class AppPlace(private val folder: File) : SongPlace {
    override val id = ID

    init {
        folder.mkdirs()
        for (file in folder.listFiles().orEmpty()) if (!file.name.endsWith(SongPlace.AUDIO)) file.delete()
    }

    private fun file(youtubeId: String) = File(folder, youtubeId + SongPlace.AUDIO)

    override fun list(): Map<String, Long>? =
        folder.listFiles()?.filter { it.name.endsWith(SongPlace.AUDIO) }?.associate { it.name.removeSuffix(SongPlace.AUDIO) to it.length() }

    override fun address(youtubeId: String): String = file(youtubeId).toURI().toString()

    override fun read(youtubeId: String): InputStream = file(youtubeId).inputStream()

    override fun begin(youtubeId: String): Part {
        val part = File(folder, youtubeId + SongPlace.PART)
        return object : Part {
            override val output = part.outputStream()

            override fun finish(): Long {
                output.close()
                val target = file(youtubeId)
                if (!part.renameTo(target)) throw IOException("Could not rename $part")
                return target.length()
            }

            override fun drop() {
                output.close()
                part.delete()
            }
        }
    }

    override fun delete(youtubeId: String) {
        file(youtubeId).delete()
    }

    override fun leave() = Unit

    companion object {
        const val ID = "app"
    }
}

/** A folder from the system's picker, also on a card or a stick. [id] is its address, with the permission in it. */
class FolderPlace(private val context: Context, override val id: String) : SongPlace {
    private val resolver = context.contentResolver
    private val folder = id.toUri()

    /** What the user picked; the folder lies in it. */
    val picked: Uri = DocumentsContract.buildTreeDocumentUri(folder.authority, DocumentsContract.getTreeDocumentId(folder))

    /** Ids of the documents by name. The system knows files only by them. */
    private val documents = ConcurrentHashMap<String, String>()

    /** What the providers of the system throw instead of an [IOException]. */
    private inline fun <T> io(run: () -> T): T = try {
        run()
    } catch (e: RuntimeException) {
        throw IOException(e)
    }

    private fun document(name: String): Uri =
        DocumentsContract.buildDocumentUriUsingTree(folder, documents[name] ?: throw FileNotFoundException(name))

    override fun list(): Map<String, Long>? = try {
        io {
            // A missing folder has no children either, so it is asked for first.
            val there = resolver.query(folder, arrayOf(Document.COLUMN_DOCUMENT_ID), null, null, null)?.use { it.moveToFirst() } == true
            if (there) songs() else null
        }
    } catch (_: IOException) {
        null
    }

    private fun songs(): Map<String, Long>? {
        val children = DocumentsContract.buildChildDocumentsUriUsingTree(folder, DocumentsContract.getDocumentId(folder))
        val columns = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_SIZE)
        return resolver.query(children, columns, null, null, null)?.use { rows ->
            val sizes = mutableMapOf<String, Long>()
            val found = mutableMapOf<String, String>()
            while (rows.moveToNext()) {
                val name = rows.getString(1) ?: continue
                found[name] = rows.getString(0)
                val youtubeId = name.removeSuffix(SongPlace.AUDIO)
                if (youtubeId != name && OfflineFiles.valid(youtubeId)) sizes[youtubeId] = rows.getLong(2)
            }
            documents.keys.retainAll(found.keys)
            documents.putAll(found)
            sizes
        }
    }

    override fun address(youtubeId: String): String = document(youtubeId + SongPlace.AUDIO).toString()

    override fun read(youtubeId: String): InputStream = io {
        resolver.openInputStream(document(youtubeId + SongPlace.AUDIO)) ?: throw FileNotFoundException(youtubeId)
    }

    /** [Part.finish] and [Part.drop] close the stream. */
    @SuppressLint("Recycle")
    override fun begin(youtubeId: String): Part = io {
        val name = youtubeId + SongPlace.PART
        remove(name)
        // Any other type would make the system add an ending of its own.
        val part = DocumentsContract.createDocument(resolver, folder, "application/octet-stream", name) ?: throw IOException("No file for $name")
        object : Part {
            override val output = resolver.openOutputStream(part) ?: throw IOException("Could not open $part")

            override fun finish(): Long = io {
                output.close()
                val target = youtubeId + SongPlace.AUDIO
                remove(target)
                val song = DocumentsContract.renameDocument(resolver, part, target) ?: throw IOException("Could not rename $part")
                documents[target] = DocumentsContract.getDocumentId(song)
                resolver.openFileDescriptor(song, "r")?.use { it.statSize } ?: 0
            }

            override fun drop() {
                try {
                    output.close()
                    io { DocumentsContract.deleteDocument(resolver, part) }
                } catch (_: IOException) {
                    // The card is gone.
                }
            }
        }
    }

    override fun delete(youtubeId: String) = remove(youtubeId + SongPlace.AUDIO)

    private fun remove(name: String) {
        if (!documents.containsKey(name)) return
        try {
            io { DocumentsContract.deleteDocument(resolver, document(name)) }
        } catch (_: IOException) {
            // Somebody else deleted it, or the card is gone: then it is found again.
        }
        documents.remove(name)
    }

    override fun leave() {
        try {
            io {
                val children = DocumentsContract.buildChildDocumentsUriUsingTree(folder, DocumentsContract.getDocumentId(folder))
                // Deleting a folder takes along whatever is in it.
                val empty = resolver.query(children, arrayOf(Document.COLUMN_DOCUMENT_ID), null, null, null)?.use { it.count == 0 } == true
                if (empty) DocumentsContract.deleteDocument(resolver, folder)
            }
        } catch (_: IOException) {
            // Not ours any more.
        }
    }

    /** "SD card: Music/Homejam". */
    fun name(): String {
        val path = DocumentsContract.getDocumentId(folder)
        val volume = path.substringBefore(':', "")
        val shown = path.substringAfter(':')
        if (folder.authority != DEVICE_FILES || volume == "primary") return shown
        val storage = context.getSystemService(StorageManager::class.java).storageVolumes.find { it.uuid == volume }
        return "${storage?.getDescription(context) ?: volume}: $shown"
    }

    companion object {
        private const val ACCESS = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        private const val DEVICE_FILES = "com.android.externalstorage.documents"

        /** A new folder of our own in what the user picked: another app or another installation may use the one that is there. */
        fun create(context: Context, picked: Uri): FolderPlace = try {
            context.contentResolver.takePersistableUriPermission(picked, ACCESS)
            val parent = DocumentsContract.buildDocumentUriUsingTree(picked, DocumentsContract.getTreeDocumentId(picked))
            val made = DocumentsContract.createDocument(context.contentResolver, parent, Document.MIME_TYPE_DIR, SongPlace.FOLDER)
            FolderPlace(context, (made ?: throw IOException("No folder in $picked")).toString())
        } catch (e: RuntimeException) {
            throw IOException(e)
        }

        fun release(context: Context, picked: Uri) = try {
            context.contentResolver.releasePersistableUriPermission(picked, ACCESS)
        } catch (_: SecurityException) {
            // Given back already.
        }
    }
}
