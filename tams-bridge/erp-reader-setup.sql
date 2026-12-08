-- tams-bridge/erp-reader-setup.sql
/*
  TAMS read-only access to a school's ERP database.
  Normally run by setup-erp-login.cmd, which supplies both values:

    sqlcmd -S localhost -E -b -i erp-reader-setup.sql -v ErpDb="dbkaiboidb" TamsPassword="..."

  To run it in SSMS instead: Query menu > SQLCMD Mode, and add these two lines at the top:
    :setvar ErpDb "dbkaiboidb"
    :setvar TamsPassword "your-password"

  Creates a login and grants read access to a few tables. It does not restart
  SQL Server, lock tables, or change anything the ERP uses. Safe to run again:
  it skips what exists and sets the password to the one given.
*/

USE [master];
GO
IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE name = 'tams_reader')
    CREATE LOGIN [tams_reader] WITH PASSWORD = '$(TamsPassword)', CHECK_POLICY = ON, DEFAULT_DATABASE = [$(ErpDb)];
ELSE
    ALTER LOGIN [tams_reader] WITH PASSWORD = '$(TamsPassword)';
GO

USE [$(ErpDb)];
GO
IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = 'tams_reader')
    CREATE USER [tams_reader] FOR LOGIN [tams_reader];
GO

-- Register and SysSetup hold passwords, ID numbers, fingerprints and finance
-- settings, so only the columns TAMS uses are readable.
GRANT SELECT ON dbo.Register (AdmnNo, names, class, StudStatus) TO [tams_reader];
GRANT SELECT ON dbo.SysSetup (OrgName)                          TO [tams_reader];
-- Staff: identity and contact columns only (no medical, bank, family or password data)
GRANT SELECT ON dbo.hrpEmployee (EmpNo, Names, IDNo, Gender, Department, Cell, WEmail, PEmail, Terminated) TO [tams_reader];

GRANT SELECT ON dbo.Class                 TO [tams_reader];
GRANT SELECT ON dbo.ClassSchedule         TO [tams_reader];
GRANT SELECT ON dbo.Programme             TO [tams_reader];
GRANT SELECT ON dbo.Term                  TO [tams_reader];
GRANT SELECT ON dbo.Subjects              TO [tams_reader];
GRANT SELECT ON dbo.StudentSubject        TO [tams_reader];
GRANT SELECT ON dbo.StudentSubjectDetails TO [tams_reader];
GRANT SELECT ON dbo.Department            TO [tams_reader];
GRANT SELECT ON dbo.TeacherSubject        TO [tams_reader];
GRANT SELECT ON dbo.TeacherSubjectDetails TO [tams_reader];
GO

PRINT 'tams_reader is ready on $(ErpDb).';
GO