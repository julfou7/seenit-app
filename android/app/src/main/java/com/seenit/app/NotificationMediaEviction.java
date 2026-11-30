package com.seenit.app;

import java.io.File;
import java.util.ArrayList;
import java.util.List;

/**
 * #868 (revue Codex #867) — Le répertoire `notification-media` est persistant et partagé avec notificationMedia.ts.
 * Au-delà de son budget, tout nouveau téléchargement d'affiche était refusé pour toujours. Les affiches qui n'ont
 * pas servi depuis 60 jours cèdent désormais la place, les plus anciennes d'abord ; une affiche récente (rappel
 * programmé, reçu encore affiché) n'est jamais supprimée pour en accueillir une autre.
 */
final class NotificationMediaEviction {
    static final long BUDGET_BYTES = 32L * 1024 * 1024;
    static final long KEEP_RECENT_MS = 60L * 24 * 60 * 60 * 1000;

    private NotificationMediaEviction() {}

    /** Vrai si `incomingBytes` tient dans le budget, après suppression éventuelle d'affiches anciennes. */
    static boolean makeRoom(File directory, File target, long incomingBytes, long now) {
        File[] files = directory.listFiles();
        long total = 0;
        List<File> stale = new ArrayList<>();
        if (files != null) for (File file : files) {
            if (!file.isFile() || file.equals(target)) continue;
            total += file.length();
            if (now - file.lastModified() >= KEEP_RECENT_MS) stale.add(file);
        }
        if (total + incomingBytes <= BUDGET_BYTES) return true;
        stale.sort((left, right) -> Long.compare(left.lastModified(), right.lastModified()));
        for (File file : stale) {
            long length = file.length();
            if (file.delete()) total -= length;
            if (total + incomingBytes <= BUDGET_BYTES) return true;
        }
        return false;
    }
}
