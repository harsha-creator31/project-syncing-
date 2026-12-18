import { eq } from 'drizzle-orm';
import { db } from './index.ts';
import { users } from './schema.ts';

export async function getOrCreateUser(
  uid: string,
  email: string,
  displayName = '',
  photoUrl = '',
) {
  try {
    const result = await db
      .insert(users)
      .values({
        uid,
        email,
        displayName,
        photoUrl,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email,
          ...(displayName ? { displayName } : {}),
          ...(photoUrl ? { photoUrl } : {}),
          updatedAt: new Date(),
        },
      })
      .returning();
    return result[0];
  } catch (error) {
    console.error('Database user upsert failed:', error);
    throw new Error('Database operation failed. Please try again later.', { cause: error });
  }
}

export async function getUserByUid(uid: string) {
  try {
    const result = await db.select().from(users).where(eq(users.uid, uid)).limit(1);
    return result[0] ?? null;
  } catch (error) {
    console.error('Database user lookup failed:', error);
    throw new Error('Database operation failed. Please try again later.', { cause: error });
  }
}

export async function updateUserSettings(
  uid: string,
  settings: {
    defaultResolution: '720p' | '1080p' | '4k';
    defaultAspectRatio: '16:9' | '9:16' | '1:1';
    defaultFps: number;
    autosaveEnabled: boolean;
    llmProvider: string;
  },
  displayName?: string,
) {
  try {
    const result = await db
      .update(users)
      .set({
        settingsJson: settings,
        ...(displayName !== undefined ? { displayName } : {}),
        updatedAt: new Date(),
      })
      .where(eq(users.uid, uid))
      .returning();
    return result[0] ?? null;
  } catch (error) {
    console.error('Database settings update failed:', error);
    throw new Error('Database operation failed. Please try again later.', { cause: error });
  }
}
