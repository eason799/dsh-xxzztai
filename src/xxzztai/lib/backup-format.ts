export const BACKUP_EXTENSION = ".xxzztai"
export const MAX_BACKUP_FILE = 31 * 1024 * 1024

export interface BackupBook {
  id: string
  title: string
  chapters: number
  notes: number
  conversations: number
  /** 备份里实际带了图片文件的插图张数。老备份（不含图片）是 0。 */
  images: number
  existing?: boolean
}

export interface BackupPreferences {
  global?: Record<string, string>
  books?: Record<string, Record<string, string>>
}

export interface BackupPreview {
  scope: "all" | "books"
  createdAt: string
  books: BackupBook[]
  localBooks: number
  includesKeys: boolean
  /** 备份文件里带的插图图片总数（老备份为 0）。 */
  images: number
  fingerprint: string
}

export interface BackupImportResult {
  books: number
  recoveryFile?: string
  preferences: BackupPreferences
}
