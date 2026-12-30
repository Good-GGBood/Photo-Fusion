// Run after an Android build with the app's Kotlin release classes and kotlin-stdlib
// on the classpath: java -cp <classpath> scripts/CheckMotionMedia.java cover.jpg clip.mp4
// Inputs are read only. Exercise the same byte-level code packaged for the phone.
import local.photofusion.mobile.MotionMedia;
import java.io.*;
import java.nio.file.*;
import java.util.Arrays;

class CheckMotionMedia {
    static final MotionMedia media = MotionMedia.INSTANCE;
    static void verify(boolean ok) {
        if (!ok) throw new AssertionError("Motion photo verification failed");
    }
    static boolean hasClip(File file) throws IOException {
        try (FileInputStream stream = new FileInputStream(file)) {
            return media.hasClip(stream.getChannel());
        }
    }
    static void inspectJpeg(File file) throws IOException {
        media.inspect(file, "image/jpeg");
    }
    static void roundTrip(File file, File photo, File movie) throws IOException {
        media.combine(photo, movie, file);
        verify(!hasClip(photo) && hasClip(file));
        MotionMedia.Motion motion = media.inspect(file, "image/jpeg");
        verify(motion != null);
        try (FileInputStream input = new FileInputStream(file)) {
            var range = media.clipRange(input.getChannel());
            verify(range != null && range.getFirst() == motion.getVideoStart());
            verify(range.getLast() + 1 == file.length() && range.getLast() - range.getFirst() + 1 == movie.length());
        }
        byte[] bytes = Files.readAllBytes(file.toPath());
        verify(Arrays.equals(Arrays.copyOfRange(bytes, (int)motion.getVideoStart(), bytes.length),
            Files.readAllBytes(movie.toPath())));
        try (RandomAccessFile clip = new RandomAccessFile(file, "rw")) {
            clip.setLength(motion.getStillEnd());
        }
        verify(!hasClip(file)); // XMP retained, clip stripped
        Files.write(file.toPath(), bytes);
        media.still(file, motion);
        verify(Files.mismatch(file.toPath(), photo.toPath()) == -1);
        verify(media.inspect(file, "image/jpeg") == null);
    }
    public static void main(String[] args) throws Exception {
        File photo = new File(args[0]), movie = new File(args[1]);
        Path folder = Files.createTempDirectory("motion-test-");
        File file = folder.resolve("test.jpg").toFile();
        File exif = folder.resolve("preview.jpg").toFile();
        try {
            verify(media.inspect(photo, "image/jpeg") == null);
            roundTrip(file, photo, movie);
            try (DataOutputStream out = new DataOutputStream(new FileOutputStream(exif))) {
                out.writeShort(0xffd8);
                out.writeShort(0xffe1);
                out.writeShort(10);
                out.writeShort(0xffd9); // Thumbnail EOI and a misleading ftyp inside APP1.
                out.writeInt(0x66747970);
                out.writeShort(0);
                byte[] source = Files.readAllBytes(photo.toPath());
                out.write(source, 2, source.length - 2);
            }
            roundTrip(file, exif, movie);
            try (FileOutputStream out = new FileOutputStream(file)) {
                Files.copy(photo.toPath(), out);
                out.write(new byte[65530]); // ftyp crosses a block boundary.
                Files.copy(movie.toPath(), out);
            }
            MotionMedia.Motion padded = media.inspect(file, "image/jpeg");
            verify(padded != null && padded.getVideoStart() == photo.length() + 65530);
            media.still(file, padded);
            verify(Files.mismatch(file.toPath(), photo.toPath()) == -1);
            try (DataOutputStream out = new DataOutputStream(new FileOutputStream(file))) {
                out.writeInt(16);
                out.writeBytes("ftypheic0000");
                out.writeInt(8 + (int)movie.length());
                out.writeBytes("mpvd");
                Files.copy(movie.toPath(), out);
            }
            MotionMedia.Motion iso = media.inspect(file, "image/heic");
            verify(iso != null && iso.getVideoStart() == 24);
            verify(hasClip(file));
            media.still(file, iso);
            verify(file.length() == 16);
            Files.write(file.toPath(), new byte[]{-1, -40, -1, -31, 0, 80, -1, -39});
            try {
                inspectJpeg(file);
                throw new AssertionError("Accepted truncated JPEG");
            } catch (IOException expected) { /* no sharing of malformed media */ }
            System.out.println("PASS: still, JPEG + MP4, EXIF thumbnail, padded clip, mpvd, malformed JPEG");
        } finally {
            Files.deleteIfExists(file.toPath());
            Files.deleteIfExists(exif.toPath());
            Files.deleteIfExists(folder);
        }
    }
}
