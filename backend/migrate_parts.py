import sqlite3
import os

def migrate(db_path, label):
    if not os.path.exists(db_path):
        print(f"Skipping {label}: file not found.")
        return

    print(f"Migrating {label}...")
    conn = sqlite3.connect(db_path)
    cursor = conn.cursor()
    
    try:
        cursor.execute("ALTER TABLE messages ADD COLUMN parts TEXT")
        conn.commit()
        print(f"Successfully added 'parts' to {label}.")
    except sqlite3.OperationalError as e:
        if "duplicate column name" in str(e).lower():
            print(f"Column 'parts' already exists in {label}.")
        else:
            print(f"Error in {label}: {e}")
    finally:
        conn.close()

if __name__ == "__main__":
    migrate(r"c:\Users\maty\OneDrive - Vyšší odborná škola a Střední škola Boskovice, příspěvková organizace\cognix\backend\database\cognix.db", "LONG_PATH")
    migrate(r"C:\onedrive\cognix\backend\database\cognix.db", "SHORT_PATH")
    migrate(r"C:\onedrive\cognix\backend\database\cognix-maty-nb.db", "NB_PATH")
